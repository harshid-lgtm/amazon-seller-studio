# Amazon seller studio

A single-page web app for Amazon sellers. It turns the 52 open-source
[nexscope-ai/amazon-skills](https://github.com/nexscope-ai/amazon-skills) playbooks
into form-based tools, adds a UK profit calculator, and reads live catalogue data
from a Navgold (Frappe/ERPNext) ERP.

## What's inside

| Area | What it does |
|------|--------------|
| **Catalogue** | Live, read-only view of active Amazon SKUs from the ERP: price vs competitive price, FBA stock, sellable warehouse stock, supplier stock, bundle stock from components, 7/30-day sales, stock cover, ERP strategy margin and action flags. Plus 7-day revenue/orders and a 30-day revenue chart. |
| **AI health check** | Sends the listed SKUs to Claude with the inventory and repricing playbooks; returns restock priorities, pricing moves and loss-makers. |
| **Profit calculator** | Instant, no AI. Profit per unit, margin, break-even ACoS and price, VAT-inclusive pricing. Can load a SKU's real costs from the ERP. |
| **7 AI tools** | Listing optimiser, keyword research, backend search terms, PPC campaign builder, review analyser, competitor analysis, product research. |
| **All 52 playbooks** | Pick any playbook and describe what you need. |

## How it runs

The page is built as a **Claude artifact**. AI features and ERP access use the
Claude artifact runtime (`window.claude.use("sample")` and `use("mcp")`), so they
work only when the page is opened as an artifact on claude.ai with the
**Navgold ERP Live AI** connector connected. Served by the included backend (see Self-hosting), everything
works with your own API keys. Opened anywhere else (e.g. GitHub Pages or a local
file), only the profit calculator works.

- No build step: `index.html` is plain HTML, CSS and JavaScript.
- Libraries from CDN: `marked` 12.0.2 and `DOMPurify` 3.5.0.
- Playbooks are loaded at runtime from `skills/*.md`; `skills/index.json` lists them.

## Self-hosting on your own server (Ubuntu)

`server/` is a small Node.js backend that makes the whole app work without claude.ai:
it serves the page, runs reports through the Claude API (official `@anthropic-ai/sdk`,
model `claude-opus-5-5`, streaming, web search when a tool uses it), and reads the ERP
through Frappe's REST API. It asks everyone for one shared password.

```bash
git clone https://github.com/harshid-lgtm/amazon-seller-studio.git
cd amazon-seller-studio
sudo bash server/install.sh          # installs Node 22 if needed, the service, and /etc/seller-studio.env
sudo nano /etc/seller-studio.env     # add ERP_API_KEY, ERP_API_SECRET (ANTHROPIC_API_KEY optional)
sudo systemctl restart seller-studio
```

Then open `http://<server-ip>:8080` and enter the password printed by the installer
(any username). To update later: `git pull && sudo bash server/install.sh`.

- **Without a Claude API key** (the default): the Catalogue and profit calculator run on the
  server, and every AI tool shows an **Open in Claude** button that opens the Claude version,
  where AI runs on each person's own claude.ai login. A claude.ai subscription can't be used
  by the server itself.
- **With a Claude API key** (optional, from platform.claude.com, billed per use): AI tools
  run directly on the server too.
- **ERP key:** create a dedicated ERP user with read-only roles and generate its API key
  and secret. Don't use Administrator.
- **Read-only by design:** the backend only makes GET requests to the ERP, and only for
  the doctypes the app uses (`Proxy SKU`, `Item`, `Amazon Product Pricing`,
  `Amazon Product Strategy`, `Amazon Daily Order Stat`, `Bin`, `Product Bundle`,
  `Supplier Item Price and Stock`).
- **Keep it on your network:** it uses plain HTTP and is meant for a LAN. Don't forward
  the port to the internet without putting HTTPS in front of it.
- Logs: `journalctl -u seller-studio -f`.

## ERP access (read-only)

The page only calls the connector's `list_documents` and `get_document` tools. It reads:

- `Proxy SKU`, `Item`, `Amazon Product Pricing`, `Amazon Product Strategy` (with cost lines)
- `Amazon Daily Order Stat`
- `Bin`, `Product Bundle` (with items), `Supplier Item Price and Stock`

Sellable warehouse stock is free stock (actual − reserved) under Main Warehouse,
excluding `AFN - NL`, `Damaged Goods - NL`, `Delivery Consolidation Warehouse - NL`
and `Subscribe & Save Goods - NL`. Stock is converted to each SKU's pack size
(`Pack of N`). ERP data is sent to Claude only when a report is run, and web search
is turned off for those runs.

## Prompt rules added on top of the playbooks

- No vendor upsell text or install commands in answers.
- Follow current Amazon policies; skip and flag playbook advice Amazon prohibits.
- Present fee figures as approximate and confirm in Seller Central.
- No follow-up questions: state assumptions and deliver.

## Credits and licence

The playbooks in `skills/` are © 2026 Nexscope AI, MIT licence (see
[`skills/LICENSE`](skills/LICENSE)), copied unmodified from
[nexscope-ai/amazon-skills](https://github.com/nexscope-ai/amazon-skills).
