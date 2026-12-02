#!/usr/bin/env bash
# VantPad auf Debian 13 (trixie) installieren oder aktualisieren.
#
# Aufruf im entpackten VantPad-Ordner als root:
#   sudo bash scripts/install-debian.sh                      # nur VantPad (Port 8420)
#   sudo bash scripts/install-debian.sh pad.example.de       # zusätzlich nginx + HTTPS (Let's Encrypt)
#
# Ein zweiter Aufruf aktualisiert: Code wird ersetzt, Konfiguration und Daten in /var/lib/vantpad bleiben.
set -euo pipefail

DOMAIN="${1:-}"
APP=/opt/vantpad
DATA=/var/lib/vantpad
SRC="$(cd "$(dirname "$0")/.." && pwd)"

[ "$(id -u)" = 0 ] || { echo "Bitte als root ausführen (sudo)."; exit 1; }
[ -f "$SRC/server/package.json" ] || { echo "Bitte im VantPad-Ordner ausführen."; exit 1; }

echo "==> Pakete"
apt-get update -qq
apt-get install -y -qq curl ca-certificates rsync build-essential python3 >/dev/null

# Debian 13 liefert Node 20, VantPad braucht Node 22 oder neuer → NodeSource
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
    echo "==> Node.js 24"
    curl -fsSL https://deb.nodesource.com/setup_24.x | bash - >/dev/null
    apt-get install -y -qq nodejs >/dev/null
fi
echo "    Node $(node -v)"

echo "==> Benutzer und Ordner"
id vantpad >/dev/null 2>&1 || useradd --system --home "$DATA" --shell /usr/sbin/nologin vantpad
mkdir -p "$APP" "$DATA"
rsync -a --delete --exclude node_modules --exclude dist --exclude .tools --exclude .git \
    --exclude 'server/vantpad.config.json' --exclude 'server/setup-token.txt' "$SRC/" "$APP/"
chown -R vantpad:vantpad "$APP" "$DATA"

echo "==> Abhängigkeiten und Oberfläche bauen"
sudo -u vantpad -H bash -c "cd '$APP/server' && npm ci --no-audit --no-fund --loglevel=error"
sudo -u vantpad -H bash -c "cd '$APP/web' && npm ci --no-audit --no-fund --loglevel=error && npm run build --silent"

URL="http://$(hostname -I | awk '{print $1}'):8420"
HOST=0.0.0.0
if [ -n "$DOMAIN" ]; then
    URL="https://$DOMAIN"
    HOST=127.0.0.1 # nur über nginx erreichbar
fi

echo "==> Dienst"
cat >/etc/systemd/system/vantpad.service <<EOF
[Unit]
Description=VantPad
After=network-online.target mariadb.service mysql.service
Wants=network-online.target

[Service]
Type=simple
User=vantpad
Group=vantpad
WorkingDirectory=$DATA
Environment=NODE_ENV=production
Environment=VANTPAD_CONFIG=$DATA/vantpad.config.json
Environment=VANTPAD_WEB=$APP/web/dist
Environment=VANTPAD_URL=$URL
Environment=VANTPAD_HOST=$HOST
Environment=PORT=8420
ExecStart=/usr/bin/node $APP/server/node_modules/tsx/dist/cli.mjs $APP/server/src/index.ts
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now vantpad >/dev/null
systemctl restart vantpad

if [ -n "$DOMAIN" ]; then
    echo "==> nginx und HTTPS für $DOMAIN"
    apt-get install -y -qq nginx certbot python3-certbot-nginx >/dev/null
    cat >/etc/nginx/sites-available/vantpad <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    client_max_body_size 5m;

    location / {
        proxy_pass http://127.0.0.1:8420;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 120s;
    }
}
EOF
    ln -sf /etc/nginx/sites-available/vantpad /etc/nginx/sites-enabled/vantpad
    nginx -t && systemctl reload nginx
    if ! certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect; then
        echo "!! Zertifikat fehlgeschlagen. Zeigt der DNS-Eintrag von $DOMAIN auf diesen Server und ist Port 80 offen?"
        echo "   Danach erneut: certbot --nginx -d $DOMAIN"
    fi
fi

# Auf den Start warten
for _ in $(seq 1 30); do
    curl -fs -o /dev/null "http://127.0.0.1:8420/api/setup/status" && break
    sleep 1
done

echo
echo "VantPad läuft: $URL"
if [ -f "$DATA/setup-token.txt" ] && ! grep -q '"setupComplete": true' "$DATA/vantpad.config.json" 2>/dev/null; then
    echo "Einrichtung:   $URL/setup"
    echo "Schlüssel:     $(cat "$DATA/setup-token.txt")"
fi
echo "Protokoll:     journalctl -u vantpad -f"
