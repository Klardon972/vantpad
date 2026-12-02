#!/usr/bin/env bash
# VantPad aktualisieren: neue vantpad.zip in den Ordner ÜBER diesem legen und ausführen.
#   cd /opt/vantpad && ./update.sh            # nimmt ../vantpad.zip
#   ./update.sh /pfad/zu/vantpad.zip
# Daten (Konfiguration, Zertifikate) liegen in Docker-Volumes und bleiben erhalten.
set -euo pipefail
cd "$(dirname "$0")"
ZIP="${1:-../vantpad.zip}"
if [ -f "$ZIP" ]; then
    command -v unzip >/dev/null || apt-get install -y -qq unzip
    TMP="$(mktemp -d)"
    unzip -q "$ZIP" -d "$TMP"
    # Neuen Stand übernehmen, eigene .env behalten
    cp -a "$TMP"/vantpad/. .
    rm -rf "$TMP"
    echo "Neuer Stand aus $ZIP übernommen."
else
    echo "Keine ZIP unter $ZIP gefunden – baue den vorhandenen Stand neu."
fi
docker compose up -d --build
docker image prune -f >/dev/null
docker compose ps
