#!/usr/bin/env bash
# Para os serviços do ePhemeral: backend e site nginx. Não mexe em build, dist, nem no site foundation.
set -euo pipefail

UNIT=ephemeral-backend
SITE_LINK=/etc/nginx/sites-enabled/ephemeral

systemctl stop "$UNIT"
systemctl disable "$UNIT" >/dev/null 2>&1 || true

rm -f "$SITE_LINK"
nginx -t
systemctl reload nginx

echo "ephemeral-backend: $(systemctl is-active "$UNIT" || true)"
echo "nginx: $(systemctl is-active nginx || true)"
