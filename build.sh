#!/usr/bin/env bash
# Sobe o ePhemeral na VPS. Idempotente: pode rodar quantas vezes quiser.
set -euo pipefail

APP_DIR=/opt/ephemeral
BACKEND_PORT=3101
WEB_PORT=8080
UNIT=ephemeral-backend
SITE=ephemeral

cd "$APP_DIR"

# 1) Dependências: sempre sincronizadas com o package-lock (OCR e e-mail entram aqui)
echo ">> npm ci"
npm ci --no-audit --no-fund

# 2) Build do frontend (vite direto: o `npm run build` quebra por erros TS pré-existentes)
echo ">> build do frontend (vite)"
npx vite build

# 3) Garante a porta do backend (3001 é usada por outro serviço nesta VPS)
sed -i "s/^const PORT = [0-9]*;/const PORT = ${BACKEND_PORT};/" server.cjs

# 4) Serviço systemd do backend
cat > /etc/systemd/system/${UNIT}.service <<UNIT_EOF
[Unit]
Description=ePhemeral backend (socket.io)
After=network.target

[Service]
WorkingDirectory=${APP_DIR}
# Variáveis de ambiente (PIX_KEY, PIX_AMOUNT, ADMIN_TOKEN...). O '-' torna o arquivo opcional.
EnvironmentFile=-/etc/ephemeral.env
ExecStart=/usr/bin/node ${APP_DIR}/server.cjs
Restart=always
User=root

[Install]
WantedBy=multi-user.target
UNIT_EOF

# 5) Site nginx: dist estático na 8080 + /socket.io para o backend
cat > /etc/nginx/sites-available/${SITE} <<'NGX_EOF'
server {
    listen 8080;
    server_name _;
    root /opt/ephemeral/dist;
    index index.html;

    location /socket.io/ {
        proxy_pass http://127.0.0.1:3101;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
        client_max_body_size 12m;
    }

    # Rotas administrativas (liberar/recusar verificação de salas), protegidas por ADMIN_TOKEN
    location /admin/ {
        proxy_pass http://127.0.0.1:3101;
        proxy_set_header Host $host;
        client_max_body_size 1m;
    }

    # Webhook do Mercado Pago (confirmação automática do Pix), validado por x-signature
    location /webhooks/ {
        proxy_pass http://127.0.0.1:3101;
        proxy_set_header Host $host;
        client_max_body_size 64k;
    }

    # Mídia (avatares, banners e fotos de salas): o backend responde com cache (ETag e versão na URL)
    location /media/ {
        proxy_pass http://127.0.0.1:3101;
        proxy_set_header Host $host;
    }

    location / {
        try_files $uri /index.html;
    }
}
NGX_EOF
ln -sfn /etc/nginx/sites-available/${SITE} /etc/nginx/sites-enabled/${SITE}

# 5b) Site HTTPS (arquivo do Certbot, fora deste script): inclui /media/ antes de /webhooks/, sem duplicar.
# O backup fica fora de sites-enabled, porque o nginx carrega tudo que estiver lá.
SSL_SITE=/etc/nginx/sites-enabled/ephemeral-ssl
if [ -f "$SSL_SITE" ] && ! grep -q "location /media/" "$SSL_SITE"; then
  mkdir -p /root/nginx-backup
  cp -L "$SSL_SITE" "/root/nginx-backup/ephemeral-ssl.bak-$(date +%s)"
  cat > /tmp/ephemeral-media.snip <<'SNIP'
    # Mídia (avatares, banners e fotos de salas)
    location /media/ {
        proxy_pass http://127.0.0.1:3101;
        proxy_set_header Host $host;
    }

SNIP
  awk -v snip=/tmp/ephemeral-media.snip '
    /^    location \/webhooks\/ \{/ && !done { while ((getline line < snip) > 0) print line; close(snip); done = 1 }
    { print }' "$SSL_SITE" > /tmp/ephemeral-ssl.new && cat /tmp/ephemeral-ssl.new > "$SSL_SITE"
  echo ">> /media/ incluído no site HTTPS"
fi

echo ">> nginx"
nginx -t
systemctl reload nginx

echo ">> systemd"
systemctl daemon-reload
systemctl enable ${UNIT} >/dev/null 2>&1
systemctl restart ${UNIT}
sleep 2

echo
echo "== status"
systemctl is-active ${UNIT} || true
systemctl is-active nginx || true
code=$(curl -s -o /dev/null -w "%{http_code}" "http://127.0.0.1:${WEB_PORT}/" || true)
echo "HTTP 127.0.0.1:${WEB_PORT} -> ${code}"
echo "Socket.io -> $(curl -s "http://127.0.0.1:${WEB_PORT}/socket.io/?EIO=4&transport=polling" | head -c 60)"
echo "Backend /health -> $(curl -s "http://127.0.0.1:${BACKEND_PORT}/health" | head -c 200)"
