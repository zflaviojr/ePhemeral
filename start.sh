#!/usr/bin/env bash
# Sobe os serviços do ePhemeral (backend + nginx). NÃO faz build: para build use /opt/ephemeral/build.sh.
set -euo pipefail

UNIT=ephemeral-backend
WEB_PORT=8080

echo ">> backend (systemd)"
systemctl restart "$UNIT"
sleep 2

echo ">> nginx"
nginx -t
systemctl reload nginx

echo
echo "== status"
systemctl is-active "$UNIT" || true
systemctl is-active nginx || true
code=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${WEB_PORT}/" || true)
echo "HTTP 127.0.0.1:${WEB_PORT} -> ${code}"
