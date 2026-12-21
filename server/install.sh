#!/usr/bin/env bash
# Installs or updates Amazon seller studio on Ubuntu. Run from the repo folder: sudo bash server/install.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo: sudo bash server/install.sh"; exit 1; }
SRC="$(cd "$(dirname "$0")/.." && pwd)"
DEST=/opt/seller-studio

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "Installing Node.js 22 from NodeSource..."
  apt-get update -y && apt-get install -y ca-certificates curl gnupg
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

id seller-studio >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin seller-studio
mkdir -p "$DEST"
cp -r "$SRC/index.html" "$SRC/skills" "$SRC/server" "$DEST/"
rm -rf "$DEST/server/node_modules"
(cd "$DEST/server" && npm install --omit=dev --no-audit --no-fund)
chown -R root:root "$DEST"

if [ ! -f /etc/seller-studio.env ]; then
  cp "$SRC/server/seller-studio.env.example" /etc/seller-studio.env
  PW="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 16)"
  sed -i "s/^APP_PASSWORD=.*/APP_PASSWORD=$PW/" /etc/seller-studio.env
  echo "Created /etc/seller-studio.env with app password: $PW"
fi
chown root:seller-studio /etc/seller-studio.env && chmod 640 /etc/seller-studio.env

cp "$SRC/server/seller-studio.service" /etc/systemd/system/seller-studio.service
systemctl daemon-reload
systemctl enable seller-studio >/dev/null
systemctl restart seller-studio
sleep 1
systemctl --no-pager --lines=5 status seller-studio || true
PORT="$(grep -E '^PORT=' /etc/seller-studio.env | cut -d= -f2)"
echo
echo "Seller studio: http://$(hostname -I | awk '{print $1}'):${PORT:-8080}"
echo "Add the ERP key and secret (and optionally a Claude API key) with: sudo nano /etc/seller-studio.env, then: sudo systemctl restart seller-studio"
