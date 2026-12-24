# Changelog

All notable changes to **ePhemeral** are documented in this file, based on repository history.

## [2026-12-24] - Fila de privadas pendentes entregue por inteiro (grande-mudanca-arq-redis-bullmq-db-v1)
- **Entrega na volta** (`lib/realtime.cjs`): as privadas pendentes saem em lotes de 100 até a fila esvaziar. Antes, cada gatilho (a volta e a varredura de 5 s) parava em 100, e quem voltava com mais de 200 pendentes perdia o resto. Antes de cada lote, confere se a pessoa segue online.
- **Sem repetição** (`lib/db.cjs`): `markDMsDelivered` só marca como entregue as mensagens que ainda estavam pendentes e devolve essas ids; só elas são enviadas. Duas entregas simultâneas, ou dois processos, não repetem a mesma mensagem.
- **Teste de volume** (`tools/dm-fila-check.cjs`): 250 privadas pendentes. A versão anterior entregava 200 e deixava 50 para a próxima volta; a corrigida entrega as 250 de uma vez, sem repetição, e a fila fica vazia.
- **Testes**: nas saturadas, 0 de 60.371 privadas offline perdidas (versão anterior: 566 de 28.746), inclusive com 2 processos e sem duplicatas. Nas realistas, 0 de 5.966. A perda online ficou em cerca de 0,1%, como antes. Detalhes na seção 10 de `docs/TESTES-ESCALA-2026-12-24.md`.
- **Configuração** (`lib/config.cjs`): `MAX_PENDING_DM_PER_USER` passa a ser o tamanho de cada lote.
- **Produção**: publicada em 24/12/2026, às 13:22 (Brasília), commit `b2f3d4e`, com um processo, junto com o front das mensagens de sistema de 10 min (já em `c929d15`). Sem migração de banco. O front anterior ficou em `/root/backups/dist-antes-3e18c76-20261224172141`. Verificado depois: `/health` com banco e Redis ok, sem FATAL no journal, site na 8080 servindo o bundle novo e socket.io respondendo. Para voltar: no checkout `/opt/ephemeral`, `git checkout 3e18c76` e `./build.sh`.

## [2026-12-24] - Testes de carga e privadas na volta (grande-mudanca-arq-redis-bullmq-db-v1)
- **Testes de escala** (`tools/load-test.cjs`, `tools/usage-check.cjs`): cargas de 300, 1000 e 2000 usuários, salas de 150 e 300, privadas realistas e saturadas, comparando a versão original, a primeira correção e a versão final. Resultados e limites em `docs/TESTES-ESCALA-2026-12-24.md`.
- **Espera final e métrica de uso**: `ESPERA_FINAL_S` conta as entregas que chegam depois da janela curta, para separar atraso de perda. A entrega passa a contar só mensagens de uso; avisos de entrada e saída não entram mais na conta.
- **Privadas na volta** (`lib/realtime.cjs`, candidata, não publicada): quando a pessoa volta, uma varredura cinco segundos depois entrega as privadas que ficaram pendentes, inclusive as gravadas enquanto a conferência de presença ainda a via offline. Não há escrita extra no envio. A primeira correção, que gravava antes da conferência e marcava como entregue depois, foi descartada: gerou duplicatas e mais perdas sob carga.
- **Pendências**: privadas acima de 100 pendentes por reconexão esperam a próxima conexão; erro fatal no encerramento sob carga; privada perdida quando o destinatário cai no meio do envio, sem confirmação do cliente.

## [2026-12-24] - Mensagens de sistema por 10 min (grande-mudanca-arq-redis-bullmq-db-v1)
- **Mensagens de sistema (`ChatRoom.tsx`)**: "entrou na sala", "saiu da sala" e o aviso de mensagem privada ficam 10 min na tela, como as mensagens dos usuários. Antes sumiam em 10 s (entrar e sair, desde 19/12) e em 15 s (aviso de privada, desde 23/12). O servidor já gravava essas mensagens com `MESSAGE_TTL_MS` (10 min), então nada mudou no servidor para isso.

## [2026-12-23] - Presença no Redis (grande-mudanca-arq-redis-bullmq-db-v1)
- **Presença entre processos** (`lib/presence.cjs`): participantes, contagens por sala (com quantas abas), carência de reconexão (`DISCONNECT_GRACE_MS`, 2 min), inatividade (`INACTIVITY_MS`, 10 min) e remoção de sala efêmera vazia ficam no Redis e valem para todos os processos. Operações com mais de uma chave são scripts Lua atômicos.
- **Processo sem sinal de vida**: um processo sem sinal por mais de `PRESENCE_DEAD_MS` (30 s) é dado como caído, e seus sockets entram em carência. Quando ele volta, restabelece a presença dos próprios sockets (testado com SIGSTOP).
- **Atividade em lote**: o registro de atividade fica em memória e vai ao Redis a cada `ACTIVITY_FLUSH_MS` (1 s). A versão intermediária gravava no máximo uma vez a cada 15 s por usuário, e a `lancamento-check` falhava de forma determinística com ela.
- **Variáveis novas**, todas com padrão: `DISCONNECT_GRACE_MS`, `GRACE_TICK_MS`, `PRESENCE_HEARTBEAT_MS`, `PRESENCE_REAP_MS`, `PRESENCE_DEAD_MS`, `SWEEP_INTERVAL_MS` e `ACTIVITY_FLUSH_MS`.
- **Testes**: `tools/presence-check.cjs` (dois processos, 30 verificações). Bateria da v2 na bancada: 9 suítes sem falhas. No código anterior, a `presence-check` faz 22 de 30, e as 8 falhas são as verificações entre processos.
- **Desempenho (mesmo dia, mesma bancada)**: com dois processos e 1000 usuários, a mediana do p95 foi de 1,9 s para 0,6 s, em três rodadas por versão. Com um processo e 300 usuários, sem piora (mediana de 978 ms para 208 ms, com muita variação). Com um processo e 1000 usuários, acima da capacidade, sem diferença significativa. No perfil de CPU, a presença ficou entre 0,4% e 0,5% do tempo do servidor. A coleta de lixo subiu cerca de 1 ponto percentual, e a causa não foi identificada. Detalhes em `docs/RELATORIO-V2.md`, seção 4.1.
- **Pendência**: um erro apareceu no log de uma rodada de carga com a presença nova (um processo, 1000 usuários) e não se repetiu em sete rodadas com log completo. A causa não foi identificada.
- **Produção**: publicada em 23/12/2026, às 23:18 (Brasília), commit `3e18c76`, com um processo. Backup em `/root/backups/presenca-redis-20261224-031811`. No desligamento, dois usuários entraram em carência de 120 s para voltar às salas e não voltaram a tempo. Verificado depois: `/health` com banco e Redis ok, sem erros no journal e conexão de leitura pelo HTTPS. Para voltar: `git reset --hard 4c2a8c8` e reinício do serviço.

## [2026-12-23] - Migração v2: PostgreSQL, Redis e BullMQ (grande-mudanca-arq-redis-bullmq-db-v1)
- **Persistência**: salas, mensagens, perfis, imagens, cobranças, verificações e comprovantes saem dos arquivos JSON e da memória e vão para PostgreSQL 16 (`lib/db.cjs`). Os arquivos antigos são importados com `tools/migrate-json-to-pg.cjs` (idempotente, com `--dry-run`).
- **Tempo real entre processos**: adapter do socket.io sobre Redis (`@socket.io/redis-streams-adapter`) e `connectionStateRecovery` de 2 min. A mensagem é gravada antes de ser transmitida.
- **Filas BullMQ** (no mesmo Redis): `verify` (OCR), `report` (e-mail, com novas tentativas) e `mp` (confirmações do Mercado Pago).
- **Imagens por URL**: avatar, banner, foto de sala e mídia de chat em `/media/...?v=`, com cache imutável e ETag. Mensagens e listas levam só a URL. No cliente, `src/utils/imageKey.ts` decide quando a foto mudou.
- **Descoberta por área**: o cliente assina as células em volta do usuário (`subscribe-area`) e o servidor manda só essas células. Com 1000 usuários, o envio da lista de salas caiu de cerca de 72 MB para 15 MB em 25 s.
- **Mercado Pago**: a chave de idempotência passou a ser o SHA-256 de sala, data de criação e valor.
- **Pool do PostgreSQL**: `PG_POOL_MAX` padrão 40 (com 20, a fila de envio crescia sob carga).
- **Correções desta etapa**: inicialização de dois processos ao mesmo tempo (`CREATE SCHEMA` dentro do advisory lock, 56a263a). A carga com dois processos agora é válida (1000 conectados, nenhuma saída de processo).
- **Testes**: suítes da v2 (`v2-check` 13/13, `init-race-check` sem falhas) e as suítes funcionais corrigidas: v2 135 OK / 0 FAIL, versão anterior 134 OK / 1 FAIL. A suíte original tinha 34 expectativas desatualizadas (96 OK / 34 FAIL).
- **Produção**: serviço `ephemeral-backend` com PostgreSQL e Redis locais, nginx com `/media/` nas duas portas e processo único. Parada de cerca de 1 min 40 s (23/12/2026, 20:29 a 20:31, horário de Brasília).
- **Porta 3101 restrita (23/12/2026, 22:08, horário de Brasília)**: `HOST=127.0.0.1` em `/etc/ephemeral.env` e reinício do serviço. A porta deixou de responder pelo endereço público; site, socket.io e webhook seguem pelo nginx.
- **Presença**: nesta etapa ainda era por processo. A presença no Redis, publicada depois, resolveu isso (entrada acima).

## [2026-12-22] - Pix automático via Mercado Pago (psp-pagseguro)
- **Provedor Mercado Pago (`server.cjs`)**: `PIX_PROVIDER=mercadopago` cria a cobrança Pix pela API de Orders (`POST /v1/orders`, `processing_mode: automatic`), com o valor da sala. O copia e cola vem da API. A cobrança é criada uma vez por sala (chave de idempotência = txid).
- **Confirmação automática**: webhook `POST /webhooks/mercadopago` (tópico Order; valida `x-signature` com `MP_WEBHOOK_SECRET`; sem segredo, só consulta a API) e consulta `GET /v1/orders/:id` no polling `get-pix-status`. Só confirma order `processed`, com valor igual ao da cobrança e da sala certa.
- **Troca de tempo**: cancela a order anterior na API (`POST /v1/orders/:id/cancel`, melhor esforço).
- **Configuração**: `MP_ACCESS_TOKEN`, `MP_PAYER_EMAIL`, `MP_WEBHOOK_SECRET`, `MP_API_BASE`. Sem token ou e-mail do pagador, a cobrança responde `pix_provider_unavailable`. A URL do webhook é configurada no painel do Mercado Pago.
- **Testes (`tools/mp-check.cjs`)**: 27 verificações contra API simulada (criação e idempotência, valor errado, polling, webhook com e sem assinatura, cancelamento, sem token). `tools/pix-check.cjs` continua com 14/14.

## [2026-12-19] - Ajustes de salas, cadastro e perfil (melhorias-finais-v0.1)
- **Sala não validada (`RoomPricing.tsx`, `server.cjs`)**: ao tocar em Verificar, a primeira tela mostra o motivo da recusa (sala não validada ou verificação não concluída). A sala definitiva some no instante do prazo (10 min): o servidor agenda a remoção e a descoberta também esconde a sala quando o prazo passa, sem esperar a próxima poda de 15 s.
- **Mensagens de sistema (`ChatRoom.tsx`, `index.css`)**: entrada, saída e aviso de mensagem privada esmaecem e recolhem nos últimos 0,8 s, em vez de sumir de uma vez.
- **Salas da tela principal (`Discovery.tsx`)**: recolher e reexibir Salas Fixas, Salas Efêmeras e Contatos Recentes anima a altura e a opacidade.
- **Cadastro (`Onboarding.tsx`)**: "Nome" vira "Nome de Exibição"; os checkboxes dizem "no meu perfil". A foto de perfil fica oculta (`SHOW_AVATAR_UPLOAD = false`), sem remover o código.
- **Reuso de comprovante**: `ALLOW_RECEIPT_REUSE` vem ligado por padrão nesta fase de testes (`ALLOW_RECEIPT_REUSE=false` desliga).
- **Cartão de perfil (`Settings.tsx`)**: nome e telefone descem para fora da faixa do banner e o nome usa a cor de destaque lilás.
- **Editor de perfil (`EditProfile.tsx`)**: botão de lixeira no canto inferior direito do banner para remover a imagem.

## [2026-12-18] - Confirmação automática do Pix e validação de comprovante por data (melhorias-finais-v0.1)
- **Confirmação do Pix (`server.cjs`, `RoomVerification.tsx`)**: depois do QR Code, o cliente consulta o status a cada 5 s (`get-pix-status`) e o servidor consulta o provedor (no máximo a cada 4 s por cobrança). Quando pago, aparece a mensagem "Pagamento confirmado" logo abaixo do card do QR Code, e o comprovante deixa de ser pedido.
- **Provedor (`PIX_PROVIDER`)**: `none` (padrão, sem conferência automática) ou `simulate` (só para teste local, confirma após `PIX_SIMULATE_PAID_AFTER_MS`). Para produção falta um PSP com cobrança dinâmica (consulta por txid ou webhook); ver `queryPixProvider`.
- **Comprovante por data (`server.cjs`)**: a data lida no comprovante (OCR) precisa ser da cobrança atual (dia de Brasília igual ou posterior à criação da cobrança). Comprovante anterior é recusado como já usado.
- **Flag `ALLOW_RECEIPT_REUSE`** (padrão `false`): com `true`, o mesmo comprovante pode ser usado em mais de uma sala e a conferência de data não se aplica. Só para modo teste.
- **Troca de tempo bloqueada após pagamento** (`set-room-duration`, `already_paid`).
- **Documento obrigatório**: o envio sem documento de identidade é recusado (`id_doc_required`).
- **Liberação automática**: a sala é liberada sozinha quando o Pix (ou o comprovante) está conferido E o documento do proprietário passou na conferência por OCR (`checkIdDocument`: parece documento oficial e cita o primeiro nome do proprietário). Sem uma das duas, a sala não é liberada. A rota `/admin` continua como alternativa.
- **Fluxo após criar sala fixa (`Discovery.tsx`)**: depois de criar, segue para a tela de tempo e, em seguida, para a verificação. O botão Verificar da lista continua igual.
- **Correções de estabilidade do OCR (`server.cjs`)**: arquivo inválido ou truncado derrubava o servidor (erro interno do Tesseract) e travava a fila. Agora a assinatura do arquivo (PNG, JPEG, WEBP) é conferida antes do OCR, há tempo limite (`OCR_TIMEOUT_MS`, padrão 60 s) e erro interno do OCR não derruba o processo. Sala "não validada" na 2ª tentativa some no prazo (`UNVALIDATED_TTL_MS`, testável por variável).
- **Modo escuro (`utils/theme.ts`, `Settings.tsx`, `main.tsx`)**: a escolha é salva no navegador e aplicada ao abrir o app.
- **Mensagens de sistema (`ChatRoom.tsx`)**: "entrou na sala" e "saiu da sala" somem 10 s depois de chegarem.
- **Testes (`tools/pix-check.cjs`)**: 14 verificações (confirmação pelo polling, comprovante obrigatório, reuso bloqueado e permitido pela flag).

## [2026-12-10] - Precisão de geolocalização e visibilidade das salas
- **Posição estável (`src/utils/geo.ts`, `Discovery.tsx`)**: leituras do GPS dentro do próprio erro de precisão não deslocam mais a posição exibida. Parado, a posição oscila poucos metros; ao se mover de fato, ela é atualizada na hora.
- **Raio de cada sala**: salas efêmeras usavam um 100 m fixo no filtro, ignorando o raio definido na criação. Agora cada sala usa o próprio raio (salas antigas sem raio mantêm 100 m efêmeras e 50 m fixas).
- **Tolerância do GPS**: a sala aparece se a distância for menor ou igual ao raio mais a imprecisão do GPS (máximo de 20 m), evitando que salas sumam por ruído.

## [2026-12-10] - Ajustes da sala fixa e botões Voltar (mudancas-finais-lancamento-v0)
- **Botões Voltar (`ph-back-btn` em `index.css`)**: todas as telas usam o mesmo botão em círculo da verificação (chat, conversa privada, configurações, edição de perfil, preços e verificação).
- **Card de perfil (`ProfilePreview.tsx`)**: sem os textos WhatsApp e Instagram; ficam só os ícones ao lado do número e do @usuário.
- **Criação de sala fixa (`Discovery.tsx`)**: sai a escolha de tempo de vida; fica só o raio de alcance.
- **Tela de preços (`RoomPricing.tsx`, `set-room-duration` em `server.cjs`)**: escolhe-se um tempo (uma opção, em roxo) e o Seguinte grava o tempo na sala e segue para o Pix.
- **Pix (`server.cjs`, `RoomVerification.tsx`)**: o Pix sai com o valor do tempo escolhido na tela de preços. Trocar o tempo zera a cobrança anterior. A tela informativa repetida foi removida.
- **Espaçamento (`Discovery.tsx`)**: mais espaço entre Salas Fixas / Salas Efêmeras e os cards.

## [2026-12-10] - Mudanças finais de lançamento (tempo de vida, preços e Pix por sala)
- **Tempo de vida da sala (`server.cjs`, `Discovery.tsx`)**: a sala fixa é criada com um tempo de vida: 1 h, 12 h, 24 h, 30 dias ou 1 ano. O tempo começa na liberação do pagamento.
- **Preços (`server.cjs`, `RoomPricing.tsx`)**: normal R$ 0,99 / 2,99 / 5,99 / 29,99 / 199,00. Promocional R$ 0,49 / 0,99 / 1,99 / 9,99 / 59,99, válido até 10/03/2027 (a data aparece na tela).
- **Pix por sala**: a cobrança é gerada com o valor do tempo escolhido e fica gravada na sala (`room.charge`). O comprovante só é aceito com o valor da cobrança, e um mesmo comprovante não serve para duas salas.
- **Tela informativa antes da verificação (`RoomVerification.tsx`)**: mostra os valores normal e promocional de cada tempo, com botão Seguir que leva à verificação.
- **Sair da sala**: o botão de voltar no topo só volta para a tela principal. O botão Sair embaixo (só dentro de sala fixa ou efêmera) é o que sai da sala.
- **Inatividade (`server.cjs`)**: quem fica 10 minutos sem atividade é removido da sala, com aviso na tela principal. Qualquer evento do socket conta como atividade.
- **Perfil na sala (`ProfilePreview.tsx`)**: ícones de WhatsApp e Instagram maiores, com o número do WhatsApp exibido.
- **Fundo da tela principal (`index.css`)**: o fundo da página acompanha a altura do conteúdo, então a cor não muda quando há muitas salas.
- **Design das outras telas**: Configurações, edição de perfil e salas usam o cabeçalho e as cores da tela principal (`ph-page`).
- **Integração**: a branch `claude/project-thread-rd7jb7` foi mesclada aqui. Em conflito de pagamento, ficou a versão de tempos (`durationKey`/`charge`). Os planos paralelos foram removidos.

## [2026-12-10] - Mudanças finais de lançamento v0 (`mudancas-finais-lancamento-v0`)
- **Tempo de vida da sala (`Discovery.tsx`, `server.cjs`)**: ao criar sala fixa, escolhe-se 1 hora, 12 horas, 24 horas, 30 dias ou 1 ano. Preços: R$ 0,99, R$ 2,99, R$ 5,99, R$ 29,99 e R$ 199,00. Promocionais: R$ 0,49, R$ 0,99, R$ 1,99, R$ 9,99 e R$ 59,99, válidos por 90 dias a partir de `PROMO_START` (padrão 10/12/2026; validade mostrada na tela). O preço vale o que estiver em vigor na criação e fica salvo na sala (`plan`, `amount`, `promo`).
- **Prazo (`server.cjs`)**: o tempo de vida da sala fixa começa na liberação pelo admin. Ao liberar, a sala ganha `expiresAt` e some quando vence.
- **Pix (`server.cjs`, `RoomVerification.tsx`)**: a cobrança sai com o valor do tempo escolhido, não mais de `PIX_AMOUNT`. O código Pix mostra o tempo da sala.
- **Verificação (`RoomVerification.tsx`, `server.cjs`)**: antes do formulário, tela informativa com a tabela de preços (normal e promocional) e o tempo escolhido, com botão Seguir. O proprietário informa o valor pago; o servidor recusa se não bater com o valor da sala (`amount_mismatch`). O `meta.json` do comprovante guarda plano, valor esperado, valor pago e txid. Conferir o comprovante na imagem continua manual (rota `/admin`).
- **Navegação das salas (`App.tsx`, `ChatRoom.tsx`)**: a seta do topo só volta para a tela principal e não sai da sala. A aba inferior esquerda virou **Sair** e só aparece dentro da sala (fixa ou efêmera), com confirmação. A aba direita "Sala" saiu.
- **Inatividade (`server.cjs`, `useEphemeralStore.ts`, `App.tsx`)**: quem fica 10 minutos sem interação com o app enquanto está numa sala é removido dela. O servidor avisa a sala ("foi removido por inatividade") e o cliente volta à tela principal com um aviso. Aos 9 minutos aparece um aviso para tocar na tela. Qualquer evento do socket e toques/rolagens no app contam como atividade.
- **Card de perfil (`ProfilePreview.tsx`)**: ícones de WhatsApp e Instagram maiores, número do WhatsApp exibido, bloco centralizado na tela com as linhas alinhadas à esquerda a partir do mesmo ponto.
- **Tela principal (`index.css`)**: o fundo da área de rolagem acompanha o crescimento das salas (antes a cor mudava depois de certo ponto).
- **Design (`Settings.tsx`, `EditProfile.tsx`)**: configurações e edição de perfil usam o padrão visual da tela principal (`ph-theme`).
- **Testes (`tools/lancamento-check.cjs`, `tools/integration-check.cjs`)**: 20 verificações novas (tabela, promoção, Pix, valor pago, liberação, inatividade). As 13 antigas continuam passando.

## [2026-12-10] - Ajustes de UI para lançamento (mudancas-finais-lancamento-v0)
- **Navegação da sala (`App.tsx`, `ChatRoom.tsx`)**: o ícone de Voltar do topo agora volta para a tela inicial sem sair da sala, com a mesma função da aba suspensa de Início. A aba de baixo passou a ser **Sair** (ícone de saída), que sai da sala expressamente pelo fluxo de confirmação. Ela só existe nas salas de chat (fixas e efêmeras), não na conversa privada nem nas outras telas. A aba "Sala" da direita foi removida.
- **Cartão de perfil (`ProfilePreview.tsx`)**: ícones de WhatsApp e Instagram maiores (18 px). O número do WhatsApp passa a aparecer. O bloco fica centralizado na tela e as duas linhas partem do mesmo ponto à esquerda.
- **Fundo da tela principal (`Discovery.tsx`)**: a área da Discovery encolhia para 100 vh quando havia muitas salas, e a cor de fundo parava no limite da tela. Agora ela não encolhe e acompanha o crescimento da lista.
- **Configurações e edição de perfil (`Settings.tsx`, `EditProfile.tsx`)**: usam o mesmo padrão visual da tela principal (cabeçalho em degradê lilás com borda curva, cartões e campos na paleta `ph-theme`, botões com o acento roxo).
## [2026-12-10] - Tempo de vida, preços e Pix por sala (mudancas-finais-lancamento-v0)
- **Tempo da sala (`Discovery.tsx`, `server.cjs`)**: ao criar sala fixa, a pessoa escolhe o tempo de vida: 1 h, 12 h, 24 h, 30 dias ou 1 ano. O tempo começa a contar na liberação da verificação.
- **Preços (`server.cjs`, tabela `PRICING`)**: normal R$ 0,99 / 2,99 / 5,99 / 29,99 / 199,00. Promocional R$ 0,49 / 0,99 / 1,99 / 9,99 / 59,99, válido até **10/03/2027** (`PROMO_VALID_UNTIL`, 90 dias). O servidor informa a promoção e a data.
- **Tela de preços (`RoomPricing.tsx`)**: antes da verificação, mostra os tempos com valor normal e promocional, a data de validade da promoção e o botão **Seguir**, que abre a verificação.
- **Cobrança Pix (`server.cjs`, `get-pix-payment`)**: o valor do código Pix é o do tempo escolhido. A cobrança fica gravada na sala (`charge`: código, valor, data). Chave padrão: `8844f960-7027-4ea6-a954-3714988c4df2`, que pode ser trocada por `PIX_KEY`.
- **Verificação funcional (`RoomVerification.tsx`, `server.cjs`, `submit-verification`)**: o proprietário informa o valor do comprovante. O servidor recusa valor diferente da cobrança da sala e recusa comprovante já usado em outra sala. Cada envio grava `meta.json` com sala, dono, tempo, valor esperado e valor pago. A leitura da imagem do comprovante continua manual (rota `/admin`).
- **Admin (`server.cjs`)**: `GET /admin/verifications` lista valor esperado e pago. Liberar a sala inicia o tempo de vida.
- **Botões da sala (`ChatRoom.tsx`, `App.tsx`)**: a seta do topo volta para a descoberta sem sair da sala. O botão **Sair** de baixo passa a sair da sala de fato (com confirmação) e só existe dentro da sala. A aba "Sala" foi removida.
- **Inatividade (`server.cjs`, `useEphemeralStore.ts`)**: quem fica mais de 10 minutos sem atividade na sala é removido, com aviso na descoberta. O cliente envia um sinal de atividade no máximo uma vez por minuto (`INACTIVITY_MS` muda o prazo).
- **Cartão de perfil (`ProfilePreview.tsx`)**: ícones de WhatsApp e Instagram maiores, número do WhatsApp exibido. Os contatos ficam centralizados e o texto de cada linha parte do mesmo ponto.
- **Fundo da descoberta (`index.css`)**: ao crescer a lista de salas, o fundo lilás acompanha todo o conteúdo. Antes, a tela era limitada a uma altura de tela e o restante ficava com a cor branca do app.
- **Visual (`Settings.tsx`, `EditProfile.tsx`, `RoomVerification.tsx`)**: configurações, edição de perfil e verificação usam a mesma paleta e o mesmo cabeçalho da descoberta.
- **Testes**: `tools/pricing-check.cjs` cobre tabela, cobrança, comprovante, liberação e inatividade. `tools/integration-check.cjs` foi atualizado para o novo fluxo de verificação (sala fixa exige tempo).

## [2026-12-10] - Fila de verificação com OCR, limites por usuário e status de verificação
- **Fila (`server.cjs`)**: o envio do comprovante entra numa fila de verificação. Um worker consome a fila por vez (`VERIFY_CONCURRENCY`, padrão 1). Ao reiniciar, as salas que estavam na fila voltam para ela.
- **OCR (`server.cjs`, Tesseract.js em português)**: o comprovante é lido e precisa mostrar o valor da cobrança da sala e a menção a Pix. O destinatário é registrado, mas não é exigido, porque o nome que o banco mostra não é fixo.
- **Status da sala**: `em verificação` (na fila), `não validada` com motivo (1ª tentativa, o proprietário pode enviar outro comprovante) e `não validada` definitiva na 2ª tentativa. Essa sala some da descoberta em 10 minutos. Comprovante repetido é recusado.
- **Registros e e-mail**: cada conclusão vai para `verification-records.json`, e as não validadas ficam lá. O relatório é enviado a `REPORT_EMAIL` (padrão joseflavioj@gmail.com) por SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`). Sem SMTP, o relatório fica pendente e é reenviado a cada 10 min.
- **Limites**: continuam os da entrada de limites abaixo (código `limit_*`), aplicados também nesta versão.
- **Verificação (`RoomVerification.tsx`)**: mostra o estado da sala e o motivo da recusa. O botão "Voltar para Descoberta" virou "Finalizar e Voltar". Os botões de voltar das telas de verificação vão sempre para a descoberta.
- **Descoberta (`Discovery.tsx`)**: os selos são EM VERIFICAÇÃO e NÃO VALIDADA, no lugar de PENDENTE.
- **Build (`build.sh`)**: `npm ci` roda sempre, para instalar `tesseract.js` e `nodemailer`.
- **Testes (`tools/verification-check.cjs`)**: 15 verificações de fila, duas tentativas, expiração de 10 min e registro.

## [2026-12-10] - Limites de salas por usuário e salas efêmeras persistidas
- **Limites de criação (`server.cjs`)**: contados sobre as salas que o próprio usuário criou e ainda existem.
  - Salas efêmeras: máximo 2 (`limit_ephemeral`).
  - Salas fixas com duração menor que 1 ano: máximo 10 (`limit_fixed_short`). Um rascunho sem tempo escolhido conta nesta faixa.
  - Salas fixas de 1 ano: máximo 1000 (`limit_fixed_yearly`).
  - A checagem acontece na criação e ao trocar o tempo da sala na tela de preços (`set-room-duration`), que recusa a troca se a nova faixa estiver cheia.
- **Mensagens (`useEphemeralStore.ts`, `RoomPricing.tsx`)**: aviso claro quando o limite é atingido.
- **Persistência (`server.cjs`)**: salas efêmeras agora são gravadas em `rooms.json` junto com as fixas, então sobrevivem a reinícios do backend. Ao carregar, efêmeras já vencidas são descartadas. As mensagens continuam só em memória (somem em 10 min, como antes).
- **Testes (`tools/limits-check.cjs`, `tools/integration-check.cjs`)**: novo teste de limites e de recarga após reinício. A verificação antiga que exigia efêmeras fora do arquivo foi trocada pela regra nova.

## [2026-12-10] - Header da Discovery: avatar mais alto e engrenagem flutuando na borda
- **Discovery (`Discovery.tsx`)**: o avatar subiu para o topo, alinhado ao título, e o padding superior do header caiu de 48 px para 12 px, eliminando o espaço vazio.
- O ícone de Configurações saiu da coluna do avatar e ficou no canto inferior direito, sobre a curva entre o lilás e o fundo claro, com fundo sólido e borda na cor do fundo para parecer flutuando.

## [2026-12-10] - Espaço entre o ícone de Configurações e a bolinha do perfil
- **Discovery (`Discovery.tsx`)**: o ícone de Configurações estava colado na bolinha do perfil. O espaçamento entre os dois passou de 6 px para 16 px.

## [2026-12-10] - Pagamento via Pix para verificar sala
- **Verificação (`RoomVerification.tsx`)**: o fluxo estava pedindo comprovante de residência. Agora o proprietário paga pelo Pix (QR code e copia e cola, com valor) e envia o **comprovante de pagamento**, além do documento de identidade. As fotos são reais (não mais simuladas).
- **Cobrança Pix (`server.cjs`)**: código BR Code estático com CRC16, gerado no servidor a partir de `PIX_KEY`, `PIX_AMOUNT`, `PIX_MERCHANT_NAME` e `PIX_MERCHANT_CITY`. Só o criador da sala recebe o código (evento `get-pix-payment`). Sem `PIX_KEY`, a tela mostra que o pagamento ainda não está disponível.
- **Substitui** a versão anterior do mesmo dia (`src/config/pix.ts` e `src/utils/pix.ts`, que foram removidos): a chave Pix agora fica no servidor, em variável de ambiente, e o comprovante é enviado de fato, não só registrado.
- **Liberação**: os comprovantes ficam em `verifications/<sala>/<data>/`. Rotas `/admin` (cabeçalho `Authorization: Bearer ADMIN_TOKEN`): `GET /admin/verifications` lista pendências, `POST /admin/rooms/:id/release` libera a sala com selo e `POST /admin/rooms/:id/reject` recusa.
- **Configuração na VPS**: `build.sh` lê `/etc/ephemeral.env` (opcional) no serviço do backend e publica `/admin/` no nginx.
- **Navegação (`App.tsx`, `Discovery.tsx`, `Settings.tsx`)**: a barra inferior sai da tela principal. Em vez dela, há um ícone de Configurações no topo, acima da bolinha do perfil. A tela de Configurações ganhou o botão Voltar, igual ao da edição de perfil.
- **Curtir (`index.css`)**: o coração ainda não curtido ficou mais claro (lilás em vez de roxo forte). Curtido continua roxo preenchido.
- **Segurança (`server.cjs`)**: o id da sala vira nome de pasta em `verifications/`. Agora só são aceitos ids com letras, números, `_` e `-` (até 64 caracteres), na criação da sala e no envio da verificação. Antes, um id com `../` podia gravar arquivos fora da pasta.

## [2026-12-10] - Configurações no topo e verificação por Pix
- **Navegação (`App.tsx`, `index.css`)**: a barra inferior (Início/Configurações e botões de recolher/reexibir) foi removida.
- **Discovery (`Discovery.tsx`)**: ícone de Configurações na barra do topo, acima da bolinha do perfil.
- **Configurações (`Settings.tsx`)**: botão Voltar no topo, no mesmo padrão da edição de perfil.
- **Curtir (`index.css`)**: o coração ainda não curtido ficou mais claro; curtido continua roxo escuro.
- **Verificação de proprietário (`RoomVerification.tsx`)**: o envio agora pede comprovante de **pagamento** (não mais comprovante de endereço). Inclui QR Code e código copia e cola do Pix, com valor de `src/config/pix.ts`.
- **Pix (`src/utils/pix.ts`, `src/config/pix.ts`)**: gerador de BR Code estático (CRC16 verificado). Para ativar, preencher `key` em `src/config/pix.ts`. Enquanto estiver vazia, a tela mostra "chave não configurada" e não gera QR. O valor (`amount`, R$ 19,90) é provisório.
- **Liberação (`server.cjs`)**: `submit-verification` registra as evidências (documento e pagamento). Eventos `admin-approve-verification` e `admin-reject-verification` liberam ou recusam a sala. Exigem a variável de ambiente `ADMIN_TOKEN` no servidor; sem ela, são recusados.

## [2026-12-10] - Contatos Recentes no topo
- **Discovery (`Discovery.tsx`)**: a seção Contatos Recentes sai do fim da tela e passa a aparecer antes de Salas Fixas.
- **Sem contatos**: a seção fica oculta. Quando o último contato expira, ela esmaece e sai da área de toque; ao surgir um contato, volta a aparecer.

## [2026-12-09] - Bolinhas da barra do topo maiores
- **Discovery (`Discovery.tsx`)**: as bolinhas de chats recentes passam de 50 px para 70 px, com largura mínima do item de 65 para 85 px.

## [2026-12-09] - Foto de perfil no cadastro some nas salas
- **Cadastro (`Onboarding.tsx`, `src/utils/compressImage.ts`)**: a foto e o banner escolhidos no cadastro eram enviados sem compressão. Foto de celular passa fácil de 1 MB e o servidor descartava o campo em silêncio (`sanitizeUser`), então a foto não aparecia nas salas. Agora cadastro e edição usam a mesma compressão (avatar 300 px, banner 800 px, JPEG 70%).
- **Usuários já criados**: a foto continua no cadastro antigo; basta editar o perfil e salvar a foto de novo.

## [2026-12-09] - Localização com watchPosition e IP aproximado
- **Localização (`Discovery.tsx`)**: troca a leitura única do GPS por `watchPosition` em alta precisão. Mostra a precisão (±m) e guarda a última posição precisa por até 2 h. A cascata antiga, que caía no IP após qualquer erro, é removida.
- **IP como último recurso**: só entra se não houver posição precisa após 20 s, e aparece como "aprox., IP". Posição aproximada não filtra salas por raio. Uma posição precisa nunca é trocada pelo IP.
- **Exibição**: a posição (com rótulo "aprox., IP" ou a precisão) aparece sempre que existir. O erro só aparece quando não há posição nenhuma.
- **Permissão negada**: o navegador não pede de novo depois de negada, então o app mostra a orientação para liberar nas configurações do navegador, com botão ↺ para tentar outra vez.
- **Correção**: o fallback antigo usava um `location` obsoleto do closure e sobrescrevia qualquer posição anterior pelo ponto de São Paulo.

## [2026-12-09] - Foto que não aparece em mensagem privada
- **Mensagem privada (`DirectChat.tsx`)**: a DM fica montada duas vezes (cópia oculta em `ChatRoom` e cópia visível em `Discovery`). O botão de foto abria o input pelo `id`, e o navegador pegava o da cópia oculta, então a foto escolhida não aparecia na tela. Agora cada instância usa o próprio ref do input.

## [2026-12-09] - Blip ao receber mensagem privada
- **Som (`src/utils/notifySound.ts`, `useEphemeralStore.ts`)**: ao chegar uma mensagem privada de outra pessoa, toca um blip curto e baixo, gerado com Web Audio (sem arquivo de som). Não toca para mensagens próprias nem para mensagens já recebidas.
- **Destravar o áudio (`notifySound.ts`)**: o áudio é liberado no primeiro toque, clique ou tecla na página, porque navegadores bloqueiam som sem gesto do usuário. O volume do blip subiu, de 0,06 para 0,2 de pico, para ficar audível em celulares.

## [2026-12-09] - Correções de salas efêmeras e troca de sala
- **Barra de contatos (`ChatRoom.tsx`)**: ao entrar em outra sala, a barra mostrava os participantes da sala anterior (com animação de saída) antes de exibir os da sala nova. Agora a troca de sala zera a barra e cancela timers pendentes da sala anterior.
- **Sala que some ao voltar para a tela principal (`useEphemeralStore.ts`)**: trocar de sala emitia `leave-room` da sala anterior. Com o usuário sozinho, a sala efêmera era removida. Agora trocar de sala não sai da anterior: só voltar para a tela principal ou trocar de sala não remove ninguém, e a sala só some quando o último participante sai de verdade.
- **Mensagens de outra sala (`server.cjs`, `useEphemeralStore.ts`)**: o servidor envia `roomId` em `new-message`, e o cliente ignora mensagens de sala que não é a ativa. Assim, o socket que continua na sala anterior não mistura mensagens entre salas.
## [2026-12-09] - Ajustes de Petiscaria, Estacionamento e Shopping
- **Cenas das salas (`RoomScene.tsx`)**: nova cena para Petiscaria (espetos e petiscos). Estacionamento ganhou vaga com carro, no lugar do P genérico. Shopping virou prédio horizontal de dois andares, e Loja ficou com as sacolas de compra. McDonald's, Burger King e KFC usam o ícone de Lanchonete, e Starbucks usa o de Cafeteria.

## [2026-12-09] - Ícones de marcas e novos tipos de lugar
- **Cenas das salas (`RoomScene.tsx`)**: ícones próprios para McDonald's, Starbucks, Burger King, Pizza Hut e KFC, em versão estilizada (não são logos oficiais). Novos: Pizzaria, Sorveteria, Posto de Combustível, Conveniência, Rodoviária, Curso, Cruzeiro (navio), Lanchonete (hambúrguer) e Calçados (tênis).
- **Correções**: Restaurante ganhou cúpula e talheres, diferente da Lanchonete. Roupas agora é camiseta, separada de Calçados.

## [2026-12-09] - Mais ícones de salas por tipo de lugar
- **Cenas das salas (`RoomScene.tsx`)**: 25 novas ilustrações: Barbearia, Clínica de Estética, Salão de Beleza, Clínica / Centro Médico, Petshop, Farmácia, Supermercado, Loja de Roupas ou Calçados, Praça de Alimentação (Food Park), Parque de Diversões, Parque Aquático, Academia de Dança, Teatro, Universidade, Biblioteca, Livraria, Música, Academia, Piscina, Quadra de Jogos, Campo de Futebol, Trem, Carro, Estacionamento, Zoológico.
- **Palavras-chave**: a correspondência agora usa palavra inteira (ou plural simples), então "bar" não pega mais "barbearia" nem "barco". Termos mais específicos são testados antes dos genéricos.

## [2026-12-09] - Animação ao recolher a barra de contatos
- **Chat da sala (`index.css`)**: a barra de participantes agora anima ao recolher e expandir, em vez de sumir de uma vez. A altura, a opacidade e a escala mudam com transição suave, e os avatares entram e saem em sequência escalonada, no mesmo estilo dos ícones da tela principal. Respeita `prefers-reduced-motion`.

## [2026-12-09] - Versão estável v1.2.0 e otimização de lentidões
- **Versão estável (`v1.2.0`)**: tag criada sobre o estado da `feature/design-proposta` (novo design de salas em cenas, cabeçalho e chats, curtidas) com o build passando.
- **Build (`ChatRoom.tsx`, `ProfilePreview.tsx`, `RoomVerification.tsx`)**: removidas variáveis e imports não usados que impediam `npm run build`.
- **Performance (`useEphemeralStore.ts`)**:
  - `pruneMessages` e `pruneRecentInteractions` (rodam a cada 5 s) devolvem o mesmo estado quando nada expirou. Antes, criavam novos arrays e re-renderizavam o app inteiro a cada ciclo.
  - `setActiveRoom` não reentra na mesma sala: ao voltar clicando na sala (depois de sair pelo botão inferior), mantém o histórico em vez de limpar e pedir tudo de novo ao servidor.
  - Ao trocar de sala, envia `leave-room` da anterior, para que as mensagens dela não apareçam na sala nova.
- **Renderização (`ChatRoom.tsx`, `Discovery.tsx`, `App.tsx`)**: seletores com `useShallow`, assinando só os campos usados. A sala fica montada oculta e antes re-renderizava a cada atualização da store.
- **Entrada na sala (`ChatRoom.tsx`)**: removido o `join-room` duplicado, que fazia o servidor reenviar todo o histórico (com mídia em base64) uma segunda vez.
- **Descoberta (`RoomScene.tsx`)**: cena das salas memoizada (`React.memo`), para não recalcular os SVGs a cada atualização da lista.

## [2026-12-08] - Curtir mensagens com coração roxo
- **Salas (`server.cjs`, `useEphemeralStore.ts`)**: eventos `toggle-message-like` e `message-liked`. O servidor guarda a lista de quem curtiu cada mensagem e envia a lista atualizada à sala.
- **Mensagens privadas (`server.cjs`)**: evento `toggle-direct-like` repassado a remetente e destinatário (`direct-message-liked`). DMs não são persistidas, então as curtidas também não são.
- **Interface (`LikeButton.tsx`, `ChatRoom.tsx`, `DirectChat.tsx`)**: botão com coração roxo para curtir. Depois de curtido, o botão mostra um coração roxo quebrado para descurtir, com a contagem ao lado.

## [2026-12-08] - Mensagens informativas de entrar/sair
- **Cliente (`ChatRoom.tsx`)**: ao sair da sala, deixou de enviar a mensagem "saiu da sala" pelo `send-message`. Esse envio fazia o servidor reescrever o remetente para o usuário (bolha comum) e duplicava a mensagem gerada pelo servidor.
- **Servidor (`server.cjs`)**: a mensagem informativa de entrada e saída continua gerada só pelo servidor, com `senderId: 'system'`, exibida como texto centralizado e discreto.

## [2026-12-08] - Robustez e escala do backend
- **Backend (`server.cjs`)**:
  - Porta padrão `3101` (a documentação antiga citava `3001`). O proxy do Vite (`vite.config.ts`) passou a apontar para `3101`, com override por `VITE_BACKEND_URL`.
  - `send-message` só aceita salas existentes em que o socket está dentro. Mensagens usam o `senderId` do socket, nunca o do payload.
  - Limite de taxa por socket (token bucket, rajada 40, 10/s) e limites de tamanho para texto, mídia e imagens de perfil/sala.
  - Poda por `setInterval` de 30 s, com limite de 200 mensagens por sala. Não há mais `filter` a cada envio.
  - Reconexão: evento `identify` com a identidade do usuário. O grupo de sockets por usuário só agenda a remoção (carência de 2 min) quando o último socket sai.
  - Persistência: só salas `fixed` vão para `rooms.json`, com escrita com debounce, atômica (arquivo temporário e `rename`) e gravação no encerramento. Um `rooms.json` inválido é preservado como backup.
  - Salas efêmeras (`adhoc`) vivem só em memória e expiram por `expiresAt` (padrão 1 h, máximo 2 h). Salas fixas aceitam `expiresAt` opcional, pronto para o prazo pago.
  - DMs: entregues por sala de socket `user:<id>`. Se o destinatário está offline, a mensagem fica numa fila curta (100 por usuário, 10 min) e é entregue na volta.
  - `update-rooms` leve (`participantCount`, sem lista de participantes). A lista completa vai só para os membros, no evento `room-participants`.
  - Autorização: só o criador (`createdById`) pode excluir a sala ou pedir verificação. `isVerified` não pode mais ser definido pelo cliente na criação.
  - Eventos `server-error` (recusas) e `room-closed` (sala encerrada ou removida).
  - Endpoint `GET /health` com contadores de sockets, usuários, salas e memória.
- **Cliente (`useEphemeralStore.ts`, `Discovery.tsx`)**:
  - Reenvia `identify` e `join-room` em cada `connect`, incluindo reconexões. Reenvia `identify` quando o perfil muda.
  - Recebe `room-participants` e `room-closed`. Contador de participantes da descoberta usa `participantCount`.
- **Testes (`tools/`)**:
  - `tools/load-test.cjs`: simulação de carga (`USERS`, `ROOMS`, `DURATION_S`). Com 1000 usuários, 100 salas e 25 s: 25 mil mensagens, 253 mil entregas, latência p95 de 139 ms, 8 mil DMs e reconexões 10/10.
  - `tools/integration-check.cjs`: 13 verificações de persistência, posse de sala, DMs offline e recarga após reinício.

## [2026-12-08] - Restore Discreet Join/Leave Messages (`server.cjs`)
- **Backend (`server.cjs`)**:
  - `buildMessage` passou a preservar `senderId: 'system'` nas mensagens informativas de entrada e saída, que voltavam a ser tratadas como mensagens de usuário (bolhas).
- **Chat (`ChatRoom.tsx`, `index.css`)**:
  - Mensagens informativas voltam a ser texto centralizado e discreto, sem bolha.

## [2026-12-08] - Instagram & WhatsApp on Profile (`74312cc`)
- **Profile Fields (`Onboarding.tsx`, `EditProfile.tsx`, `useEphemeralStore.ts`)**:
  - Added an Instagram field to sign-up and profile editing; a leading `@` is stripped automatically.
  - Added options to show Instagram and WhatsApp on the user's profile card.
- **Profile Card (`ProfilePreview.tsx`)**:
  - The card shows Instagram and WhatsApp only when the user has allowed it.

## [2026-12-07] - Deploy na VPS e scripts de operação
- **Backend (`server.cjs`)**:
  - Porta do backend alterada de `3001` para `3101` na VPS, porque a `3001` já é usada por outro serviço. Esta é uma mudança específica da VPS.
- **Scripts de operação (`build.sh`, `start.sh`, `stop.sh`)**:
  - Versionados no repositório. `build.sh` instala dependências, gera o frontend com Vite, configura o serviço systemd do backend e o site do nginx na porta 8080.
- **Ambiente de produção**:
  - `/opt/ephemeral` passou a ser um clone Git do branch `claude/project-thread-km4n4a`, servido pelo nginx e pelo `ephemeral-backend`.

## [2026-12-07] - Chat Image Viewer & Side Tabs
- **Image Viewer (`ChatRoom.tsx`, `DirectChat.tsx`, `index.css`)**:
  - Images in room and private chats open full screen on tap, with a close button and tap-outside to close.
  - Styled with `.image-viewer-*` classes that fit the mobile viewport and respect safe-area insets.
- **Side Tabs (`SideTab.tsx`, `App.tsx`, `index.css`)**:
  - Added a collapsible white tab on the left inside a room to open the home screen without leaving the room.
  - Added a collapsible room-colored tab on the right on home screens to return to the room.
  - Tabs are small, sit above the message bar, stay anchored to the 480px app column, and collapse to a handle at the edge.
- **Room Persistence (`App.tsx`)**:
  - The active room stays mounted while another screen is open, so returning does not re-announce the join.

## [2026-12-07] - Discovery Header, Room Section Toggles & Server Port
- **Discovery Header (`Discovery.tsx`)**:
  - Reduced header top padding from `58px` to `16px` and bottom padding from `64px` to `40px`.
  - Reduced the stats bar vertical padding from `14px` to `8px` and the number size from `1.25rem` to `1.1rem`.
- **Collapsible Room Sections (`Discovery.tsx`)**:
  - Added a collapse/expand toggle to the left of the "+" button in the Fixed Rooms (`Salas Fixas`) and Ephemeral Rooms (`Salas Efêmeras`) sections, with a fade and collapse animation of about 0.35s (commit `ce51217`).
- **Deployment Scripts**:
  - Added `build.sh` to build the app.
  - Added `start.sh` to start the app.
  - Added `stop.sh` to stop the app.
  - Pushed to GitHub in commit `e2e4c26` on branch `claude/project-thread-km4n4a`.
- **Server (`server.cjs`)**:
  - Changed the server port to `3101`.

## [2026-04-27] - Ephemeral Direct Messaging & UI Refinements
- **Profile Preview (`ProfilePreview.tsx`)**:
  - Created user profile preview modal triggered when clicking a participant's avatar in a room sidebar, with a button to start a 1-on-1 direct chat.
  - Updated profile name color to use the app's primary color (`var(--primary-color) !important`).
- **Ephemeral Direct Messaging (`DirectChat.tsx`, `useEphemeralStore.ts`, `server.cjs`)**:
  - Implemented 1-on-1 private chat with a 10-minute ephemeral lifecycle and automatic pruning, matching the `ChatRoom` design without the participant sidebar.
  - Added recent contacts tracking (`recentInteractions`) on the Discovery screen with 10-minute expiration.
- **Global Chat Styles (`index.css`, `ChatRoom.tsx`, `DirectChat.tsx`)**:
  - Consolidated chat styles into `src/index.css` and removed duplicated local `<style>` blocks so `ChatRoom` and `DirectChat` share consistent layout and effects.
- **Layout & Navigation (`App.tsx`)**:
  - Hidden the bottom navigation bar when `activeDirectChat` is open to prevent UI overlap.
- **Private DM Notifications & Unread Indicators (`useEphemeralStore.ts`, `Discovery.tsx`)**:
  - Refactored `unreadDirectMessages` from `Set<string>` to `Record<string, boolean>` for reliable React reactivity.
  - Added a red notification dot and pulse animation (`unread-dot`, `unread-pulse`) on recent contact avatars in `Discovery.tsx` when unread DMs arrive, clearing automatically when opened.
  - Added a private system notification in the active room visible only to the DM recipient.

## [Recent Updates]
- **Avatar & Optimistic UI** (`95c8e71`, `0226cf5`, `1349568`):
  - Fixed message avatar alignment and centering to match sidebar behavior.
  - Implemented optimistic UI for instant message rendering, reducing perceived lag.
  - Added message avatars in chat and increased user disconnection grace period to 2 minutes.
- **Mobile Stability & Geolocation** (`ae31a85`, `34032f2`, `5f4cb13`):
  - Fixed `EditProfile` mobile scrolling/layout and added connection grace period for users.
  - Fixed iOS viewport scroll jumping, adjusted chat input width/centering, and stabilized UI on mobile keyboards.
  - Refactored geolocation with cascade fallback (accuracy, cache, IP) and added Haversine spatial radius filtering.
- **UI Polish & Image Compression** (`f1cec99`, `0966a8a`, `684348a`, `3e0b86a`):
  - Repositioned "Create Room" modal close button to top-right (`Discovery.tsx`).
  - Added client-side canvas image compression (banners 800px, avatars 300px) in `EditProfile.tsx` to fix mobile `QuotaExceededError` on save.
  - Restored premium `ChatRoom` design with minimal mobile keyboard viewport recalibration on blur.
- **Design System Harmonization** (`336baa2`, `d94b815`, `c2a37d6`, `ee0c189`):
  - Harmonized `Settings.tsx` and `EditProfile.tsx` colors, button labels, and typography with `Discovery.tsx`.
  - Standardized `EditProfile` header (white background, rounded corners, matched width) and made camera icons always visible.
- **Layout & Mobile Responsiveness** (`563e10a`, `a4a648e`, `7ffacfb`):
  - Implemented `100dvh` full-screen mobile responsiveness, full-width chat footer, and height-limited sidebar.
  - Locked viewport scaling in `index.html`.
- **Real-Time Sync & State Fixes** (`11ce510`, `9bd8bf8`):
  - Synced `activeRoom` state on `update-rooms` socket events to refresh participant lists and redirect on room deletion.
  - Fixed explicit TypeScript types for room search.

## [v1.1] - Smart Scroll & Cleanup (`fe39117`)
- Added smart scroll behavior in `ChatRoom.tsx`.
- Implemented backend participant cleanup (`server.cjs` mapping `socket.id` to `userId`) and automatic pruning of empty temporary rooms.

## [v1.0] - Initial Release (`c003d8c`)
- Real-time messaging with Express + Socket.io (`server.cjs`) and React + Zustand frontend.
- Premium glassmorphic UI, room discovery, and smart scroll.
