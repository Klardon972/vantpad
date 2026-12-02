#!/usr/bin/env bash
# Lokale, portable MariaDB nur für Entwicklung und Tests (Port 3307).
# Nutzung: scripts/devdb.sh start | stop | sql "<statement>" | load <datei.sql> <db>
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MDB="$ROOT/.tools/mariadb-11.4.4-winx64"
DATA="$ROOT/.tools/data"
PORT=3307

case "$1" in
  start)
    if [ ! -d "$DATA" ]; then
      "$MDB/bin/mariadb-install-db.exe" --datadir="$(cygpath -w "$DATA")" --password=vantpad >/dev/null
    fi
    "$MDB/bin/mariadbd.exe" --datadir="$(cygpath -w "$DATA")" --port=$PORT --console >"$ROOT/.tools/mariadb.log" 2>&1 &
    for i in $(seq 1 30); do
      if "$MDB/bin/mariadb.exe" -uroot -pvantpad -P$PORT -h127.0.0.1 -e "select 1" >/dev/null 2>&1; then echo "MariaDB läuft auf Port $PORT"; exit 0; fi
      sleep 1
    done
    echo "MariaDB startet nicht, siehe .tools/mariadb.log"; exit 1;;
  stop)
    "$MDB/bin/mariadb-admin.exe" -uroot -pvantpad -P$PORT -h127.0.0.1 shutdown;;
  sql)
    "$MDB/bin/mariadb.exe" -uroot -pvantpad -P$PORT -h127.0.0.1 -e "$2";;
  load)
    "$MDB/bin/mariadb.exe" -uroot -pvantpad -P$PORT -h127.0.0.1 "$3" < "$2";;
  *) echo "start | stop | sql | load";;
esac
