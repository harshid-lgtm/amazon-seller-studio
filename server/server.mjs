// Amazon seller studio: self-hosted backend.
// Serves the app, runs Claude reports with the Claude API, and reads Navgold ERP (read-only).
// Configuration comes from environment variables (see seller-studio.env.example).
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");
const env = process.env;
const PORT = Number(env.PORT || 8080);
const HOST = env.HOST || "0.0.0.0";
const MODEL = env.CLAUDE_MODEL || "claude-opus-5-5";
const PASSWORD = env.APP_PASSWORD || "";
const ERP_URL = (env.ERP_URL || "https://navgold.l.frappe.cloud").replace(/\/+$/, "");
const ERP_AUTH = env.ERP_API_KEY && env.ERP_API_SECRET ? `token ${env.ERP_API_KEY}:${env.ERP_API_SECRET}` : "";
const hasClaude = !!(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
const claude = hasClaude ? new Anthropic() : null;

if (!PASSWORD) { console.error("APP_PASSWORD is not set. Set it in /etc/seller-studio.env and restart."); process.exit(1); }

// The only ERP doctypes the app reads. Everything is a GET: nothing can be changed through this server.
const DOCTYPES = new Set(["Proxy SKU", "Item", "Amazon Product Pricing", "Amazon Product Strategy", "Amazon Daily Order Stat", "Bin", "Product Bundle", "Supplier Item Price and Stock"]);
const TYPES = { ".html": "text/html; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8", "": "text/plain; charset=utf-8" };

// ---------- helpers ----------
function authorised(req) {
  const h = req.headers.authorization || "";
  if (!h.startsWith("Basic ")) return false;
  const pass = Buffer.from(h.slice(6), "base64").toString("utf8").split(":").slice(1).join(":");
  const a = crypto.createHash("sha256").update(pass).digest(), b = crypto.createHash("sha256").update(PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
async function readJson(req, max = 4 * 1024 * 1024) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error("Request too large"), { status: 413 }); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { throw Object.assign(new Error("Bad JSON"), { status: 400 }); }
}

// ---------- static files ----------
async function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath).replace(/^\/+/, "") || "index.html";
  if (rel.split("/").some(p => p.startsWith(".") || p === "server" || p === "node_modules")) return send(res, 404, "Not found", "text/plain");
  const file = path.resolve(ROOT, rel);
  if (!file.startsWith(ROOT + path.sep)) return send(res, 404, "Not found", "text/plain");
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": rel === "index.html" ? "no-cache" : "max-age=300", "x-content-type-options": "nosniff" });
    res.end(data);
  } catch { send(res, 404, "Not found", "text/plain"); }
}

// ---------- Claude ----------
async function runSample(req, res) {
  const { prompt, webSearch } = await readJson(req);
  if (typeof prompt !== "string" || !prompt.trim()) return send(res, 400, { code: "bad_request", message: "No prompt" });
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
  const line = o => res.write(JSON.stringify(o) + "\n");
  const ctl = new AbortController();
  res.on("close", () => { if (!res.writableEnded) ctl.abort(); });

  const messages = [{ role: "user", content: prompt }];
  const tools = webSearch ? [{ type: "web_search_20260318", name: "web_search", max_uses: 8 }] : undefined;
  let before = "", text = "", container, final, sources = [];
  try {
    for (let turn = 0; turn < 5; turn++) {
      const stream = claude.beta.messages.stream({
        model: MODEL,
        max_tokens: 64000,
        thinking: { type: "adaptive" },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        ...(tools ? { tools } : {}),
        ...(container ? { container } : {}),
        messages,
      }, { signal: ctl.signal });
      let last = 0;
      stream.on("text", (_delta, snapshot) => {
        text = before + snapshot;
        if (Date.now() - last > 120) { last = Date.now(); line({ type: "text", text }); }
      });
      final = await stream.finalMessage();
      if (final.container?.id) container = final.container.id;
      for (const b of final.content) {
        if (b.type === "web_search_tool_result" && Array.isArray(b.content))
          for (const r of b.content) if (r.url) sources.push({ url: r.url, title: r.title || r.url });
      }
      before = text;
      if (final.stop_reason !== "pause_turn") break;
      messages.push({ role: "assistant", content: final.content });
    }
    const out = final.content.filter(b => b.type === "text").map(b => b.text).join("");
    if (final.stop_reason === "refusal") return line({ type: "error", code: "refused", message: "Claude declined this request. Try rewording it." }), res.end();
    const seen = new Set();
    sources = sources.filter(s => !seen.has(s.url) && seen.add(s.url));
    line({ type: "done", text: text || out, truncated: final.stop_reason === "max_tokens" || final.stop_reason === "pause_turn", sources });
  } catch (e) {
    if (ctl.signal.aborted) return res.end();
    const code = e instanceof Anthropic.RateLimitError ? "rate_limited"
      : e instanceof Anthropic.AuthenticationError ? "auth"
      : e instanceof Anthropic.PermissionDeniedError ? "auth"
      : e instanceof Anthropic.APIConnectionError ? "unreachable" : "server_error";
    const message = code === "rate_limited" ? "Too many requests right now: wait a minute and try again"
      : code === "auth" ? "The server's Claude API key was rejected. Check ANTHROPIC_API_KEY in /etc/seller-studio.env."
      : code === "unreachable" ? "The server couldn't reach the Claude API. Check its internet connection."
      : "Claude API error: " + (e?.message || "unknown");
    console.error("[sample]", code, e?.status || "", e?.message);
    line({ type: "error", code, message });
  }
  res.end();
}

// ---------- Navgold ERP (read-only) ----------
async function erpFetch(p, params) {
  const url = `${ERP_URL}${p}${params ? "?" + new URLSearchParams(params) : ""}`;
  const r = await fetch(url, { headers: { authorization: ERP_AUTH, accept: "application/json" }, signal: AbortSignal.timeout(30000) });
  const body = await r.json().catch(() => null);
  if (!r.ok) {
    const msg = body?.errors?.[0]?.message || body?.message || body?.exception || `HTTP ${r.status}`;
    throw Object.assign(new Error(String(msg).slice(0, 300)), { code: r.status === 401 || r.status === 403 ? "erp_auth" : r.status >= 500 ? "server_unavailable" : "tool_error" });
  }
  return body;
}
async function runErp(req, res) {
  const { tool, input } = await readJson(req, 256 * 1024);
  const doctype = input?.doctype;
  if (!DOCTYPES.has(doctype)) return send(res, 403, { code: "blocked_by_policy", message: `Reading ${doctype} isn't allowed` });
  try {
    if (tool === "list_documents") {
      const limit = Math.min(Math.max(Number(input.limit) || 20, 1), 5000);
      const params = { limit: String(limit + 1), start: String(Math.max(Number(input.start) || 0, 0)) };
      if (input.fields) params.fields = JSON.stringify(input.fields);
      if (input.filters) params.filters = JSON.stringify(input.filters);
      if (input.order_by) params.order_by = String(input.order_by);
      const body = await erpFetch(`/api/v2/document/${encodeURIComponent(doctype)}`, params);
      const rows = Array.isArray(body?.data) ? body.data : [];
      return send(res, 200, { payload: { documents: rows.slice(0, limit), has_next_page: rows.length > limit || !!body?.has_next_page } });
    }
    if (tool === "get_document" && typeof input.name === "string") {
      const body = await erpFetch(`/api/v2/document/${encodeURIComponent(doctype)}/${encodeURIComponent(input.name)}`);
      return send(res, 200, { payload: body?.data ?? null });
    }
    return send(res, 400, { code: "bad_request", message: "Unknown ERP tool" });
  } catch (e) {
    console.error("[erp]", doctype, e?.code, e?.message);
    const code = e?.name === "TimeoutError" ? "server_unavailable" : e?.code || "upstream_error";
    send(res, 502, { code: code === "erp_auth" ? "tool_error" : code, message: code === "erp_auth" ? "the server's ERP API key was rejected" : e?.message });
  }
}

// ---------- routing ----------
http.createServer(async (req, res) => {
  try {
    if (!authorised(req)) {
      res.writeHead(401, { "www-authenticate": 'Basic realm="Seller studio", charset="UTF-8"', "content-type": "text/plain" });
      return res.end("Password required");
    }
    const { pathname } = new URL(req.url, "http://x");
    if (pathname === "/api/health") return send(res, 200, { selfHosted: true, sample: hasClaude, erp: !!ERP_AUTH, webSearch: hasClaude, model: MODEL });
    if (pathname === "/api/sample" && req.method === "POST") return hasClaude ? await runSample(req, res) : send(res, 503, { code: "unavailable", message: "No Claude API key on the server" });
    if (pathname === "/api/erp" && req.method === "POST") return ERP_AUTH ? await runErp(req, res) : send(res, 503, { code: "server_not_connected", message: "No ERP key on the server" });
    if (pathname.startsWith("/api/")) return send(res, 404, { code: "not_found" });
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed", "text/plain");
    return await serveStatic(req, res, pathname);
  } catch (e) {
    console.error("[server]", e);
    if (!res.headersSent) send(res, e.status || 500, { code: "server_error", message: e.message });
    else res.end();
  }
}).listen(PORT, HOST, () => console.log(`Seller studio on http://${HOST}:${PORT} (Claude: ${hasClaude ? MODEL : "off"}, ERP: ${ERP_AUTH ? ERP_URL : "off"})`));
