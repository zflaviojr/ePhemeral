# ePhemeral — Project Documentation & AI Handoff

## 1. Overview
**ePhemeral** is a real-time, location-aware ephemeral messaging web application. Users discover nearby temporary or fixed chat rooms, join with a customizable profile (avatar, banner, bio), exchange real-time messages (including optimistic UI updates), and leave with ephemeral exit animations.

- **Repository**: `https://github.com/zflaviojr/ePhemeral`
- **Branch**: `main` (produção atual: `grande-mudanca-arq-redis-bullmq-db-v1`, arquitetura v2; versão anterior na tag `v1.3.0-stable-pre-redis`)

---

## 2. Tech Stack & Dependencies

### Frontend
- **Framework**: React `^19.2.4` + TypeScript `~6.0.2`
- **Build Tool**: Vite `^8.0.4` (`@vitejs/plugin-react ^6.0.1`)
- **State Management**: Zustand `^5.0.12` (persisting only essential user profile/contact data to `localStorage` to avoid `QuotaExceededError`)
- **Real-Time Client**: `socket.io-client ^4.8.3`
- **i18n**: `i18next ^26.0.4`, `react-i18next ^17.0.3`, `i18next-browser-languagedetector ^8.2.1`, `i18next-http-backend ^3.0.4`
- **Icons**: `lucide-react ^1.8.0`

### Backend
- **Runtime**: Node.js 22+ (a produção roda Node 24)
- **Server**: Express `^5.2.1` + `http`, porta `3101`
- **WebSockets**: `socket.io ^4.8.3` (`maxHttpBufferSize: 1e7` / 10 MB para mídia de chat em base64), com `connectionStateRecovery` de 2 min e `@socket.io/redis-streams-adapter ^0.3.1` para falar entre processos pelo Redis.
- **CORS**: `cors ^2.8.6` (`origin: "*"`)
- **Persistência (fonte de verdade)**: PostgreSQL 16 (`pg`). Salas, mensagens (validade de 10 min), perfis, imagens, cobranças Pix, verificações e comprovantes ficam no banco. O schema é criado na inicialização (`lib/db.cjs`, sob advisory lock).
- **Redis 7**: adapter do socket.io e base das filas.
- **Filas (BullMQ `^6.9.1`)**: `verify` (OCR da verificação), `report` (e-mail, com novas tentativas), `mp` (confirmações de pagamento do Mercado Pago).
- **Imagens**: avatar, banner, foto de sala e mídia de chat ficam no banco e são entregues por URL (`/media/...?v=`), com cache imutável e ETag. Mensagens e listas levam só a URL.
- **Presença** (salas, participantes, contagens, carência de reconexão, inatividade e saída de sala vazia): no Redis (`lib/presence.cjs`), então vale para todos os processos. Operações que mexem em mais de uma chave rodam em Lua, de forma atômica.
- **Room limits per user**: 2 ephemeral rooms, 10 fixed rooms under 1 year, 1000 fixed rooms of 1 year (enforced on the server by `createdById`).

### Dev & Linting
- ESLint `^9.39.4`, `typescript-eslint ^8.58.0`, `eslint-plugin-react-hooks ^7.0.1`, `eslint-plugin-react-refresh ^0.5.2`

---

## 3. Architecture & Key Files

| File / Path | Purpose |
| :--- | :--- |
| `server.cjs` | Entrada do backend (porta `3101`). Inicializa PostgreSQL, Redis, o adapter do socket.io, as filas e as rotas; poda as salas expiradas ao subir; encerra com segurança. |
| `lib/config.cjs` | Variáveis de ambiente e constantes: `DATABASE_URL`, `REDIS_URL`, `PG_POOL_MAX` (40), `PORT` (3101), `HOST` (`0.0.0.0`), `PG_SCHEMA` (só para testes), carência e varredura da presença (`DISCONNECT_GRACE_MS`, `SWEEP_INTERVAL_MS`, `GRACE_TICK_MS`, `ACTIVITY_FLUSH_MS`, `PRESENCE_HEARTBEAT_MS`, `PRESENCE_REAP_MS`, `PRESENCE_DEAD_MS`), limites, Pix e verificação. |
| `lib/db.cjs` | Acesso ao PostgreSQL: schema e consultas de salas, mensagens, perfis, imagens, cobranças, verificações e comprovantes. Transação só quando há mais de uma escrita. |
| `lib/realtime.cjs` | Eventos do socket.io: entrar e sair de sala, mensagens (gravadas antes de transmitir), presença, descoberta por área, mensagens diretas, verificação e poda. |
| `lib/presence.cjs` | Presença das salas no Redis, para todos os processos: membros e abas, carência de reconexão, inatividade e processos sem sinal de vida. Operações que mexem em mais de uma chave são scripts Lua atômicos. |
| `lib/geo.cjs` | Células geográficas (passo de `0,05°`): a lista de salas vai só às células vizinhas do usuário. |
| `lib/wire.cjs` | Formato dos dados enviados aos clientes e validação de entrada. |
| `lib/media.cjs` | Imagens: tipo validado pelo conteúdo (JPEG, PNG, WEBP), chave de versão (`imageKey`) e limites. |
| `lib/http.cjs` | Rotas HTTP: `/health`, `/media/...` (cache imutável e ETag), `/admin/...` (com `ADMIN_TOKEN`) e `/webhooks/mercadopago`. |
| `lib/redis.cjs` | Cliente Redis e adapter do socket.io entre processos. |
| `lib/queues.cjs` | Filas BullMQ: `verify` (2 tentativas), `report` (100 tentativas, a cada 10 min) e `mp` (8 tentativas, com backoff). |
| `lib/verify.cjs` | Verificação de salas fixas: OCR do comprovante e do documento (Tesseract.js). O resultado é gravado no banco. |
| `lib/charges.cjs` | Cobrança Pix por sala, com o valor do tempo escolhido. |
| `lib/pix.cjs` | BR Code estático (EMV, CRC16) e cliente da API de Orders do Mercado Pago. |
| `lib/events.cjs` | Eventos internos entre módulos (verificação, pagamento, poda). Não cruzam processos. |
| `tools/migrate-json-to-pg.cjs` | Importa o formato antigo (`rooms.json`, `verification-records.json`, `verifications/`) para o PostgreSQL. Idempotente, com `--dry-run`. |
| `vite.config.ts` | Vite dev server (`host: true`, port `5173`, `allowedHosts: true`) com proxy de `/socket.io` e `/media` para `VITE_BACKEND_URL` (padrão `http://localhost:3101`). |
| `src/hooks/useEphemeralStore.ts` | Central Zustand store & Socket.io client. Syncs `activeRoom`, handles optimistic messaging, room deletion redirects, selective persistence, and the discovery area (`subscribe-area`). |
| `src/utils/imageKey.ts` | Chave de imagem (mesma regra de `lib/media.cjs`), usada para saber se a foto mudou antes de enviá-la. |
| `src/components/features/Discovery.tsx` | Room discovery screen, Haversine spatial radius filtering, geolocation cascade fallback (accuracy, cache, IP), and "Create Room" modal. |
| `src/components/features/ChatRoom.tsx` | Main chat UI, smart scroll, message avatars, `100dvh` mobile layout, iOS/mobile keyboard viewport recalibration, and `smokeEffectExit` participant leave animation. |
| `src/components/features/ProfilePreview.tsx` | Modal displaying a room participant's profile (avatar, banner, bio) with a button to start a 1-on-1 direct chat. |
| `src/components/features/DirectChat.tsx` | Ephemeral 1-on-1 direct messaging UI sharing the global chat design from `src/index.css` (without the participant sidebar). |
| `src/index.css` | Globalized chat styles shared between `ChatRoom` and `DirectChat`. |
| `src/components/features/EditProfile.tsx` | Profile editor with client-side canvas image compression (banners -> 800px, avatars -> 300px) to prevent `localStorage` `QuotaExceededError`. |
| `src/components/features/Settings.tsx` | App settings screen harmonized with the Discovery color system. |
| `src/components/features/RoomVerification.tsx` | Verificação de proprietário: documento + comprovante de pagamento Pix (QR e copia e cola). |
| `src/config/pix.ts` | Chave Pix, nome, cidade e valor da verificação. Preencher `key` para ativar o pagamento. |
| `src/utils/pix.ts` | Gerador do payload Pix (BR Code, CRC16). |
| `src/components/base/Base.tsx` | Shared base UI components (`Button`, etc.). |
| `src/design-system.css` | Global design tokens, CSS variables (`primary-dark` lilac, `glass-panel`, etc.). |
| `index.html` | Viewport meta tag locked to prevent mobile input zoom/shifting. |

---

## 4. Running Locally

### Requirements
- **Node.js** 22 ou superior
- **npm**
- **PostgreSQL 16** e **Redis 7**. Os padrões são `postgres://ephemeral:ephemeral@127.0.0.1:5432/ephemeral` (`DATABASE_URL`) e `redis://127.0.0.1:6379/0` (`REDIS_URL`).

### Setup & Start
1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the backend (porta `3101`), com `DATABASE_URL` e `REDIS_URL` apontando para o seu PostgreSQL e Redis. Use `HOST=127.0.0.1` para não expor a porta na rede:
   ```bash
   node server.cjs
   ```
3. Start the frontend Vite dev server (port `5173`):
   ```bash
   npm run dev
   ```
4. Build for production:
   ```bash
   npm run build
   ```
5. Lint check:
   ```bash
   npm run lint
   ```

### Testes
Os testes ficam em `tools/`. Cada execução usa um schema próprio (`PG_SCHEMA`) e um banco de teste (`TEST_DATABASE_URL`, com nome `ephemeral_test`). Nunca rode os testes contra a base de produção.
- **Baterias funcionais (v2)**: `integration-check`, `lancamento-check`, `limits-check`, `pix-check`, `pricing-check`, `verification-check` e `mp-check`. Exemplo: `BACKEND=v2 TEST_DATABASE_URL=... TEST_REDIS_URL=... node tools/integration-check.cjs`.
- **`v2-check`**: dois processos sobre o mesmo banco e Redis, recuperação de conexão, mídia por URL e áreas de descoberta.
- **`presence-check`**: dois processos com a presença no Redis: participantes e contagens, saída, sala efêmera, abas, carência, inatividade, processo travado (SIGSTOP) e morto (SIGKILL), DMs, exclusão e encerramento com SIGTERM. Usa tempos curtos por ambiente (`DISCONNECT_GRACE_MS`, `PRESENCE_DEAD_MS` etc.) e cria um schema próprio. 30 verificações.
- **`init-race-check`**: dois processos iniciando ao mesmo tempo sobre um schema novo (regressão da falha corrigida em 56a263a). Use `ROUNDS` para o número de rodadas.
- **`load-test.cjs`**: carga com `USERS`, `ROOMS`, `DURATION_S`, `SERVERS` e `PG_POOL_MAX`. Resultados e método em `docs/RELATORIO-V2.md`.
- **`migrate-json-to-pg.cjs`**: `node tools/migrate-json-to-pg.cjs <pasta> [--dry-run]`.

---

## 5. Como Colocar no Ar com Cloudflare Tunnel

Para expor o **ePhemeral** publicamente com **HTTPS** (necessário para a API de Geolocalização nativa do navegador e testes em dispositivos móveis) sem precisar configurar servidor externo, utilize o **Cloudflare Tunnel (`cloudflared`)**.

### Pré-requisitos
- **Node.js** e **npm** instalados (dependências instaladas via `npm install`).
- **cloudflared** instalado e disponível no PATH do sistema.
- PostgreSQL e Redis em execução (ver "Running Locally").
- `vite.config.ts` configurado com `host: true`, `allowedHosts: true` e proxy de `/socket.io` e `/media` para `http://localhost:3101` (já configurado no projeto).

### Passo a Passo para Subir
1. **Iniciar o Backend (porta `3101`)**:
   ```bash
   node server.cjs
   ```
2. **Iniciar o Frontend (porta `5173`)**:
   ```bash
   npm run dev
   ```
3. **Iniciar o Túnel Cloudflare apontando para o Vite**:
   ```bash
   cloudflared tunnel --url http://localhost:5173
   ```
4. **Acessar o Link Gerado**:
   - O `cloudflared` exibirá uma URL pública temporária no formato `https://<subdominio>.trycloudflare.com`.
   - Todo o tráfego HTTP e WebSocket (`/socket.io`) passa pelo Vite na porta `5173` e é redirecionado automaticamente para o backend na porta `3101`.
   - **Nota**: Como é um Quick Tunnel, a URL muda a cada reinício do comando `cloudflared`.

---

## 6. Deployment Guide (Production)

### Produção atual (VPS)
- **Código**: `/opt/ephemeral` (checkout do branch `grande-mudanca-arq-redis-bullmq-db-v1`). Serviço systemd `ephemeral-backend` (`WorkingDirectory=/opt/ephemeral`, `EnvironmentFile=-/etc/ephemeral.env`), com um único processo de `node server.cjs`.
- **Dados**: PostgreSQL 16 (banco `ephemeral`) e Redis 7, ambos locais. As credenciais ficam em `/etc/ephemeral.env` (`DATABASE_URL`, `REDIS_URL`), fora do Git. Nunca cole esses valores em chat, commit ou documentação.
- **nginx**: o site da porta 8080 e o site HTTPS (Certbot) encaminham `/socket.io/`, `/media/`, `/admin/` e `/webhooks/` para `127.0.0.1:3101`. A rota `/media/` é incluída no site HTTPS pelo `build.sh`, sem duplicar.
- **Publicar uma versão**: `./build.sh` dentro de `/opt/ephemeral`. Ele roda `npm ci`, o build do front, reescreve a unidade systemd e as rotas do nginx, reinicia o serviço e confere `/health`.
- **Migração do formato antigo (JSON)**: primeiro `node tools/migrate-json-to-pg.cjs /opt/ephemeral --dry-run`, depois sem `--dry-run`. É idempotente: rodar de novo não duplica nada.
- **Reversão**: parar o serviço, voltar o checkout à tag `v1.3.0-stable-pre-redis`, restaurar `rooms.json`, `verification-records.json` e `verifications/` do backup feito antes da migração (em `/root/backups/`) e reiniciar o serviço.

### Hospedagem separada (alternativa)

Because **GitHub Pages** only serves static files (HTML/CSS/JS) and cannot run `server.cjs`, production requires splitting Frontend and Backend:

1. **Backend (`server.cjs`)**:
   - Deploy to a Node.js + WebSocket host (e.g., **Railway**, **Render**, or **Fly.io**) with SSL/HTTPS enabled.
   - Note: HTTPS is required for native browser Geolocation API to work without falling back to IP/default coordinates.
2. **Frontend (`dist/`)**:
   - Update `SERVER_URL` in `src/hooks/useEphemeralStore.ts` to point to the deployed backend URL (or use an environment variable like `VITE_SERVER_URL`).
   - If hosting on GitHub Pages (`<user>.github.io/ePhemeral/`), set `base: '/ePhemeral/'` in `vite.config.ts`.
   - Build (`npm run build`) and deploy `dist/` via GitHub Actions or `gh-pages`.

---

## 7. Known Constraints & Next Steps for AI Continuation
- **Geolocation**: Native browser geolocation requires HTTPS in production; local HTTP uses a cascade fallback (cached coords / IP / default).
- **Verificação automática**: o comprovante entra numa fila e é lido por OCR (Tesseract.js). Até 2 tentativas: na 2ª sem validação a sala fica não validada e some em 10 min. Registros e comprovantes ficam no PostgreSQL (tabelas `verifications` e `verification_files`); relatório por e-mail (SMTP) pela fila `report`. Salas efêmeras são persistidas e continuam após reinício do backend; as mensagens expiram em 10 min.
- **Limites por usuário**: 2 salas efêmeras; 10 fixas de menos de 1 ano; 1000 fixas de 1 ano.
- **Liberação manual (admin)**: continua disponível pelas rotas `/admin/...` com `ADMIN_TOKEN`.
- **Direct Messaging**: Ephemeral 1-on-1 private chats are implemented with a 10-minute expiration lifecycle, unread indicators in Discovery, and recipient-only system notifications in rooms.
- **Free-Tier Backend Sleep**: Free hosting tiers (Render/Railway) may sleep after inactivity, causing initial WebSocket connection delay. Não se aplica à VPS atual.
- **Pix (verificação de salas)**: configurado por variáveis em `/etc/ephemeral.env` (`PIX_KEY`, `PIX_MERCHANT_NAME`, `PIX_MERCHANT_CITY`, `PROMO_START`, `ADMIN_TOKEN`). O valor da cobrança é o do tempo de vida escolhido na sala (tabela em `PLANS` no `server.cjs`). Sem `PIX_KEY` a cobrança fica indisponível. Liberação e recusa: rotas `/admin/...` com token. Comprovantes no PostgreSQL (tabela `verification_files`, fora do Git). Verificação: `VERIFY_CONCURRENCY`, `REPORT_EMAIL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`. Confirmação automática: `PIX_PROVIDER` (`none` padrão, `simulate` só para teste). Reuso de comprovante: `ALLOW_RECEIPT_REUSE` (padrão `true` na fase de testes; `false` volta à regra de produção). Testes: `node tools/pix-check.cjs`.
- **Pix via Mercado Pago (`PIX_PROVIDER=mercadopago`)**: a cobrança é criada pela API de Orders (`POST /v1/orders`, `processing_mode: automatic`, `payment_method` `pix`/`bank_transfer`). O copia e cola vem em `transactions.payments[0].payment_method.qr_code`. A confirmação é automática: webhook em `/webhooks/mercadopago` (tópico Order, assinatura `x-signature` validada com `MP_WEBHOOK_SECRET`) e consulta `GET /v1/orders/:id` pelo polling do cliente. Só marca como paga se a order for da sala (`external_reference`), do mesmo valor (`total_amount`) e `processed`. Trocar o tempo da sala cancela a order anterior (`POST /v1/orders/:id/cancel`). A chave de idempotência é o SHA-256 de sala, data de criação e valor (40 caracteres hex). A API de Payments está sendo descontinuada e não é mais usada. A URL do webhook fica no painel do Mercado Pago. Variáveis: `MP_ACCESS_TOKEN`, `MP_PAYER_EMAIL` (obrigatória), `MP_WEBHOOK_SECRET`, `MP_API_BASE`. Vencimento: padrão do Mercado Pago (24 h). Testes com API simulada: `node tools/mp-check.cjs`. Ver também `PIX_PROVIDER` acima.
- **Inatividade**: quem fica 10 min sem interação numa sala é removido dela (`INACTIVITY_MS`, só para testes). Testes: `node tools/lancamento-check.cjs`.
- **Tempo e preço das salas fixas**: tabela `PRICING` em `server.cjs` (1 h, 12 h, 24 h, 30 dias, 1 ano; normal e promocional, promoção até `PROMO_VALID_UNTIL`). A cobrança Pix usa o valor do tempo escolhido e fica gravada na sala (`charge`). O comprovante precisa ter o mesmo valor e não pode ser reutilizado.
- **Inatividade na sala**: 10 minutos sem atividade removem o usuário da sala (`INACTIVITY_MS`). O cliente envia `activity` a cada minuto no máximo.
- **Desempenho**: medições e comparação v1 × v2 em `docs/RELATORIO-V2.md`. Com um processo, a v2 sustenta cerca de 300 usuários (300 msg/s) com p95 parecido ao da v1, mas satura um núcleo com 1000 remetentes. Com dois processos (1000 usuários), uma rodada deu p95 de 176 ms, que não se repetiu. Com a presença no Redis, três rodadas deram entre 446 e 694 ms, e a versão anterior deu entre 897 e 2.456 ms na mesma bancada (`docs/RELATORIO-V2.md`, seção 4.1). Manter `PG_POOL_MAX` em 40 (ver abaixo).

### Arquitetura v2: limitações e próximos passos
- **Presença no Redis** (`lib/presence.cjs`): participantes, contagens, carência de reconexão, inatividade e a saída de sala vazia valem para todos os processos. Limites conhecidos:
  - quem fecha uma aba numa sala, tendo outra aba conectada fora dela, continua listado na sala até sair por inatividade (10 min). Isso já era assim com a presença em memória;
  - um processo sem sinal de vida por mais de `PRESENCE_DEAD_MS` (30 s) é dado como caído pelos outros, e os sockets dele entram em carência. Quando ele volta, restabelece a presença dos próprios sockets sozinho (testado com SIGSTOP).
  - a atividade do usuário é gravada no Redis em lote (`ACTIVITY_FLUSH_MS`, 1 s). Por isso a inatividade, em qualquer processo, pode demorar até esse lote a refletir um evento recente.
- **Pool do PostgreSQL**: `PG_POOL_MAX` = 40 por processo. Com N processos, N × `PG_POOL_MAX` deve ficar abaixo de `max_connections` (100 por padrão). Com pool de 20, a fila de envio cresce sob carga (p50 3,4 s com 300 usuários); com 40, 29 ms. Pool de 60 piorou o p95 (787 ms).
- **Durabilidade**: `synchronous_commit` fica ligado (padrão). Desligar daria cerca de 2x menos latência, mas pode perder as últimas mensagens em caso de queda. Não foi adotado.
- **Mensagens**: validade de 10 min (`expires_at`). A poda apaga as expiradas. Mensagens sem mídia são um único INSERT em autocommit; com mídia, uma transação.
- **Porta 3101**: `HOST` padrão `0.0.0.0`, então a porta responde em todas as interfaces. Em produção, `HOST=127.0.0.1` está em `/etc/ephemeral.env` desde 23/12 (o nginx é o ponto de entrada). Em outra máquina, defina o mesmo valor ou bloqueie a porta no firewall.
- **Inicialização**: o schema é criado sob advisory lock, incluindo o `CREATE SCHEMA` (corrigido em 56a263a: dois processos subindo juntos colidiam).
- **Verificação de integridade**: `tools/init-race-check.cjs`, `tools/v2-check.cjs` e `tools/presence-check.cjs` cobrem a inicialização concorrente, os dois processos e a presença entre eles.
- **High-Concurrency Testing**: a carga com dois processos mede transporte, persistência e entrega; ela não verifica a presença (isso é o `presence-check`).
