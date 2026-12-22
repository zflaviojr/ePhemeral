# ePhemeral — Project Documentation & AI Handoff

## 1. Overview
**ePhemeral** is a real-time, location-aware ephemeral messaging web application. Users discover nearby temporary or fixed chat rooms, join with a customizable profile (avatar, banner, bio), exchange real-time messages (including optimistic UI updates), and leave with ephemeral exit animations.

- **Repository**: `https://github.com/zflaviojr/ePhemeral`
- **Branch**: `main`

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
- **Runtime**: Node.js
- **Server**: Express `^5.2.1` + `http`
- **WebSockets**: `socket.io ^4.8.3` (`maxHttpBufferSize: 1e7` / 10MB for Base64 images)
- **CORS**: `cors ^2.8.6` (`origin: "*"`)
- **Storage**: Local JSON file (`rooms.json`) for room metadata, both fixed and ephemeral rooms (survive backend restarts); participants and messages are transient/in-memory.
- **Room limits per user**: 2 ephemeral rooms, 10 fixed rooms under 1 year, 1000 fixed rooms of 1 year (enforced on the server by `createdById`).

### Dev & Linting
- ESLint `^9.39.4`, `typescript-eslint ^8.58.0`, `eslint-plugin-react-hooks ^7.0.1`, `eslint-plugin-react-refresh ^0.5.2`

---

## 3. Architecture & Key Files

| File / Path | Purpose |
| :--- | :--- |
| `server.cjs` | Express + Socket.io backend. Manages room lifecycle, `socket.id` ↔ `userId` mapping, 2-minute disconnection grace period, automatic pruning of empty temporary rooms, and `rooms.json` persistence. Runs on port `3001`. |
| `vite.config.ts` | Vite dev server (`host: true`, port `5173`, `allowedHosts: true`) with WebSocket proxy `/socket.io` -> `http://localhost:3001`. |
| `src/hooks/useEphemeralStore.ts` | Central Zustand store & Socket.io client. Syncs `activeRoom`, handles optimistic messaging, room deletion redirects, and selective persistence. |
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
- **Node.js** (v18+ recommended)
- **npm**

### Setup & Start
1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the backend WebSocket server (port `3001`):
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

---

## 5. Como Colocar no Ar com Cloudflare Tunnel

Para expor o **ePhemeral** publicamente com **HTTPS** (necessário para a API de Geolocalização nativa do navegador e testes em dispositivos móveis) sem precisar configurar servidor externo, utilize o **Cloudflare Tunnel (`cloudflared`)**.

### Pré-requisitos
- **Node.js** e **npm** instalados (dependências instaladas via `npm install`).
- **cloudflared** instalado e disponível no PATH do sistema.
- `vite.config.ts` configurado com `host: true`, `allowedHosts: true` e proxy de `/socket.io` para `http://localhost:3001` (já configurado no projeto).

### Passo a Passo para Subir
1. **Iniciar o Backend (porta `3001`)**:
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
   - Todo o tráfego HTTP e WebSocket (`/socket.io`) passa pelo Vite na porta `5173` e é redirecionado automaticamente para o backend na porta `3001`.
   - **Nota**: Como é um Quick Tunnel, a URL muda a cada reinício do comando `cloudflared`.

---

## 6. Deployment Guide (Production)

Because **GitHub Pages** only serves static files (HTML/CSS/JS) and cannot run `server.cjs`, production requires splitting Frontend and Backend:

1. **Backend (`server.cjs`)**:
   - Deploy to a Node.js + WebSocket host (e.g., **Railway**, **Render**, or **Fly.io**) with SSL/HTTPS enabled.
   - Note: HTTPS is required for native browser Geolocation API to work without falling back to IP/default coordinates.
2. **Frontend (`dist/`)**:
   - Update `SERVER_URL` in `src/hooks/useEphemeralStore.ts` to point to the deployed backend URL (or use an environment variable like `VITE_SERVER_URL`).
   - If hosting on GitHub Pages (`<user>.github.io/ePhemeral/`), set `base: '/ePhemeral/'` in `vite.config.ts`.
   - Build (`npm run build`) and deploy `dist/` via GitHub Actions or `gh-pages`.

---

## 6. Known Constraints & Next Steps for AI Continuation
- **Geolocation**: Native browser geolocation requires HTTPS in production; local HTTP uses a cascade fallback (cached coords / IP / default).
- **Verificação automática**: o comprovante entra numa fila e é lido por OCR (Tesseract.js). Até 2 tentativas: na 2ª sem validação a sala fica não validada e some em 10 min. Registros em `verification-records.json`; relatório por e-mail (SMTP). Salas efêmeras existem só em memória e somem ao reiniciar o backend (comportamento atual, não persistido).
- **Limites por usuário**: 2 salas efêmeras; 10 fixas de menos de 1 ano; 1000 fixas de 1 ano.
- **Liberação manual (admin)**: continua disponível pelas rotas `/admin/...` com `ADMIN_TOKEN`.
- **Direct Messaging**: Ephemeral 1-on-1 private chats are implemented with a 10-minute expiration lifecycle, unread indicators in Discovery, and recipient-only system notifications in rooms.
- **Free-Tier Backend Sleep**: Free hosting tiers (Render/Railway) may sleep after inactivity, causing initial WebSocket connection delay.
- **Pix (verificação de salas)**: configurado por variáveis em `/etc/ephemeral.env` (`PIX_KEY`, `PIX_MERCHANT_NAME`, `PIX_MERCHANT_CITY`, `PROMO_START`, `ADMIN_TOKEN`). O valor da cobrança é o do tempo de vida escolhido na sala (tabela em `PLANS` no `server.cjs`). Sem `PIX_KEY` a cobrança fica indisponível. Liberação e recusa: rotas `/admin/...` com token. Comprovantes em `verifications/` (fora do Git).  Verificação: `VERIFY_CONCURRENCY`, `REPORT_EMAIL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `VERIFY_RECORDS_FILE`. Confirmação automática: `PIX_PROVIDER` (`none` padrão, `simulate` só para teste). Reuso de comprovante: `ALLOW_RECEIPT_REUSE` (padrão `true` na fase de testes; `false` volta à regra de produção). Testes: `node tools/pix-check.cjs`.
- **Pix via Mercado Pago (`PIX_PROVIDER=mercadopago`)**: a cobrança é criada pela API de Orders (`POST /v1/orders`, `processing_mode: automatic`, `payment_method` `pix`/`bank_transfer`). O copia e cola vem em `transactions.payments[0].payment_method.qr_code`. A confirmação é automática: webhook em `/webhooks/mercadopago` (tópico Order, assinatura `x-signature` validada com `MP_WEBHOOK_SECRET`) e consulta `GET /v1/orders/:id` pelo polling do cliente. Só marca como paga se a order for da sala (`external_reference`), do mesmo valor (`total_amount`) e `processed`. Trocar o tempo da sala cancela a order anterior (`POST /v1/orders/:id/cancel`). A API de Payments está sendo descontinuada e não é mais usada. A URL do webhook fica no painel do Mercado Pago. Variáveis: `MP_ACCESS_TOKEN`, `MP_PAYER_EMAIL` (obrigatória), `MP_WEBHOOK_SECRET`, `MP_API_BASE`. Vencimento: padrão do Mercado Pago (24 h). Testes com API simulada: `node tools/mp-check.cjs`. Ver também `PIX_PROVIDER` abaixo.
- **Inatividade**: quem fica 10 min sem interação numa sala é removido dela (`INACTIVITY_MS`, só para testes). Testes: `node tools/lancamento-check.cjs`.
- **Tempo e preço das salas fixas**: tabela `PRICING` em `server.cjs` (1 h, 12 h, 24 h, 30 dias, 1 ano; normal e promocional, promoção até `PROMO_VALID_UNTIL`). A cobrança Pix usa o valor do tempo escolhido e fica gravada na sala (`charge`). O comprovante precisa ter o mesmo valor e não pode ser reutilizado.
- **Inatividade na sala**: 10 minutos sem atividade removem o usuário da sala (`INACTIVITY_MS`). O cliente envia `activity` a cada minuto no máximo.
- **High-Concurrency Testing**: Current in-memory room/participant pruning is tested for standard usage; load testing recommended before scaling.
