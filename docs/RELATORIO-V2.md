# Relatório: migração v2 (PostgreSQL, Redis e BullMQ)

- **Branch**: `grande-mudanca-arq-redis-bullmq-db-v1` (commit `1968da8`)
- **Versão anterior**: tag `v1.3.0-stable-pre-redis` (commit `5683678`, branch `psp-pagseguro`)
- **Data**: 23/12/2026 (horário de Brasília)
- **Ambiente de medição**: VPS com 4 vCPU e 8 GB de RAM, compartilhada com nginx, PostgreSQL, Redis e outros serviços. O gerador de carga roda no mesmo host, então os números absolutos variam de uma rodada para outra.

---

## 1. Resumo

- **Em produção**: a v2 está no ar desde 23/12/2026, das 20:29 às 20:31 (parada de cerca de 1 min 40 s para a migração e o build). Às 21:54 entrou a correção de inicialização (seção 3), com reinício de cerca de 4 s.
- **Funcional**: a v2 passou em todas as suítes corrigidas (135 de 135) e na suíte própria da v2 (13 de 13). A versão anterior, com as mesmas suítes corrigidas, passou em 134 de 135. A diferença é real: ela grava a verificação com atraso.
- **Desempenho com um processo (o que roda em produção)**: com 300 usuários, a v2 fica no mesmo nível da v1 no p95 (256 ms contra 245 ms). Com 1000 remetentes, ela satura um núcleo e o p95 vai a 6,5 s, contra 357 ms da v1.
- **Desempenho com dois processos**: com 1000 usuários, a v2 teve p95 de 176 ms e 104% de entrega. Esse número depende da presença entre processos, que ainda não está correta (seção 7).
- **Ganhos**: mensagens gravadas antes de serem transmitidas, dados que sobrevivem a reinício, 20% menos bytes recebidos com 1000 usuários e lista de salas enviada 5 vezes menor.
- **Pioras**: mais CPU por entrega (de 24% a 52%) e mais memória (de 1,7 a 2,2 vezes por processo).
- **Decisão pendente**: a presença (participantes, contagens e saída de sala vazia) ainda é por processo. Produção roda com um processo. Ver seção 7.

---

## 2. O que mudou

- **Persistência**: salas, mensagens, perfis, imagens, cobranças, verificações e comprovantes vão para PostgreSQL 16 (`lib/db.cjs`). O formato antigo (JSON e pasta `verifications/`) é importado com `tools/migrate-json-to-pg.cjs`.
- **Tempo real entre processos**: adapter do socket.io sobre Redis (`@socket.io/redis-streams-adapter`) e `connectionStateRecovery` de 2 min. A mensagem é gravada antes de ser transmitida; sem mídia, é um único INSERT.
- **Filas BullMQ** no mesmo Redis: `verify` (OCR), `report` (e-mail) e `mp` (confirmações do Mercado Pago).
- **Imagens por URL**: avatar, banner, foto de sala e mídia de chat em `/media/...?v=`, com cache imutável e ETag. Mensagens e listas levam só a URL.
- **Descoberta por área**: o cliente assina as células de 0,05° em volta do usuário, e o servidor manda só essas células.
- **Mercado Pago**: a chave de idempotência passou a ser o SHA-256 de sala, data de criação e valor.
- **Pool do PostgreSQL**: `PG_POOL_MAX` padrão 40 por processo.
- **Frontend**: duas alterações (`src/hooks/useEphemeralStore.ts` e o novo `src/utils/imageKey.ts`). Nenhuma tela mudou.
- **Produção**: serviço `ephemeral-backend`, nginx com `/media/` nas duas portas (8080 e HTTPS) e `build.sh` para publicar.

---

## 3. Testes funcionais

| Suíte | Antes (suíte original, v1) | v1 com suíte corrigida | v2 com suíte corrigida |
| :--- | :---: | :---: | :---: |
| integration | 14 OK / 3 FAIL | 16 / 1 | 17 / 0 |
| lancamento | 3 / 17 | 21 / 0 | 21 / 0 |
| limits | 14 / 0 | 14 / 0 | 14 / 0 |
| pix | 14 / 0 | 14 / 0 | 14 / 0 |
| pricing | 18 / 5 | 27 / 0 | 27 / 0 |
| verification | 6 / 9 | 15 / 0 | 15 / 0 |
| mp | 27 / 0 | 27 / 0 | 27 / 0 |
| **Total** | **96 / 34** | **134 / 1** | **135 / 0** |

- **Suíte própria da v2** (`v2-check`): 13 de 13. Cobre dois processos sobre o mesmo banco e Redis, recuperação de conexão, mídia por URL e áreas de descoberta.
- **Inicialização simultânea** (`init-race-check`): antes da correção, 5 e 6 falhas em 60 inicializações simultâneas (duas rodadas). Depois, 0 em 60 e 0 em 60. A falha derrubava um dos processos ao subir (`duplicate key ... pg_namespace`), e foi ela que tornou inválida a primeira rodada de carga com dois processos.
- **Sobre a suíte original**: as 34 falhas vieram de expectativas que não batem mais com o comportamento atual do app (documento de identidade, formato do comprovante, nomes da API de planos, remoção por inatividade, reuso de comprovante e rascunho de sala). Ajustei as expectativas, não o app, e rodei as mesmas suítes nas duas versões.
- **Única diferença real na v1**: a checagem "verificação pendente persistida" falha porque a v1 grava com atraso de cerca de 500 ms. A v2 grava na hora.

---

## 4. Desempenho

**Método.** Mesmo script de carga (`tools/load-test.cjs`) nas duas versões, no mesmo host. Cada rodada tem 25 s de tráfego, com 1 mensagem por segundo por usuário e uma mensagem direta a cada 3 s. As salas são de 10 usuários (100 salas para 1000 usuários; 30 salas para 300). Cada usuário envia um avatar de 30 KB (na v1, no `identify`; na v2, por `update-images`). São feitas 10 reconexões aleatórias por rodada. A latência é medida do envio ao recebimento. A entrega é uma estimativa (o esperado é aproximado), então valores perto de 100% são o esperado.

**300 usuários (cerca de 300 mensagens por segundo, 30 salas)**

| Métrica | v1 (1 processo) | v2 (1 processo, pool 20) | v2 (1 processo, pool 40) | v2 (2 processos, pool 20) |
| :--- | ---: | ---: | ---: | ---: |
| Entrega (%) | 102,6 | 104,1 | 104,5 | 104,5 |
| Latência p50 (ms) | 13 | 3.430 | 29 | 400 |
| Latência p95 (ms) | 245 | 5.234 | 256 | 1.274 |
| Latência p99 (ms) | 470 | 5.528 | 363 | 1.722 |
| Mensagem direta p95 (ms) | 259 | 5.669 | 490 | 1.821 |
| Pronto para o tráfego (ms) | 2.591 | 11.630 | 4.160 | 6.701 |
| CPU do servidor (s) | 13,7 | 32,8 | 20,2 | 40,8 |
| CPU no tráfego (s) | 12,6 | 20,8 | 16,3 | 31,4 |
| CPU por entrega (µs) | 161 | 270 | 200 | 425 |
| Memória pico (MB) | 139 | 272 | 310 | 525 (soma) |
| Bytes por mensagem recebida | 150 | 205 | 205 | 205 |
| Total recebido estimado (MB) | 16,4 | 27,2 | 25,0 | 25,2 |

**1000 usuários (cerca de 1000 mensagens por segundo, 100 salas)**

| Métrica | v1 (1 processo) | v2 (1 processo, pool 20) | v2 (1 processo, pool 40) | v2 (2 processos, pool 20) | v2 (2 processos, pool 40) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Entrega (%) | 102,5 | 45,1 | 94,0 | 97,0 | 104,1 |
| Latência p50 (ms) | 117 | 9.934 | 2.872 | 5.121 | 20 |
| Latência p95 (ms) | 357 | 21.085 | 6.460 | 7.252 | 176 |
| Latência p99 (ms) | 705 | 21.673 | 7.185 | 7.861 | 364 |
| Mensagem direta p95 (ms) | 322 | 21.186 | 7.023 | 7.991 | 763 |
| Pronto para o tráfego (ms) | 6.624 | 16.878 | 15.489 | 8.630 | 5.764 |
| CPU do servidor (s) | 23,8 | 40,9 | 40,7 | 53,0 | 41,9 |
| CPU no tráfego (s) | 19,6 | 22,7 | 24,7 | 36,8 | 32,6 |
| CPU por entrega (µs) | 79 | 201 | 103 | 156 | 120 |
| Memória pico (MB) | 268 | 499 | 458 | 703 (soma) | 720 (soma) |
| Bytes por mensagem recebida | 151 | 205 | 206 | 206 | 206 |
| Total recebido estimado (MB) | 117,4 | n/d | 82,6 | 90,0 | 93,4 |
| Entradas confirmadas | 1000/1000 | 1000/1000 | 1000/1000 | 1000/1000 | 998/1000 |
| Reconexões ok | 10/10 | 10/10 | 10/10 | 10/10 | 10/10 |
| Saídas de processo | — | — | — | — | 0 |

A rodada de 2 processos e pool 40 é a válida. Uma rodada anterior com a mesma configuração (`alta-v2-2p-pool40b`) não vale: um processo caiu ao subir (a falha de inicialização da seção 3) e só 500 de 1000 usuários conectaram.

**Tamanho do pool do PostgreSQL** (300 usuários, 1 processo):

| Configuração | p50 (ms) | p95 (ms) | Mensagem direta p95 (ms) |
| :--- | ---: | ---: | ---: |
| `PG_POOL_MAX` 20 | 3.430 | 5.234 | 5.669 |
| `PG_POOL_MAX` 40 (padrão adotado) | 29 | 256 | 490 |
| `PG_POOL_MAX` 60 | 52 | 787 | 1.046 |
| 40 com `synchronous_commit` desligado (só teste, não adotado) | 36 | 227 | 296 |

Com pool de 20, as conexões ficam ocupadas enquanto o commit espera o disco, e a fila de envio cresce. Com 60, há mais disputa pelo disco e o p95 piora. Por isso o padrão ficou em 40.

**Variação entre rodadas.** A mesma configuração varia bastante: duas rodadas da v1 com 1000 usuários (`v1-f` e `v1-prof`) tiveram p95 de 357 ms e 812 ms. As tabelas usam rodadas completas e válidas. Recomendo ler os números como ordem de grandeza. O campo de saídas de processo só existe nas rodadas mais recentes; as demais não o registram.

---

## 5. Indicadores de melhora e piora

| Indicador | v1 | v2 | Efeito |
| :--- | :--- | :--- | :--- |
| Mensagem gravada antes de ser transmitida | Não (gravação com atraso de ~500 ms) | Sim | **Melhora** |
| Dados após reinício do processo | Salas efêmeras em memória se perdem | Persistidos no PostgreSQL | **Melhora** |
| Lista de salas enviada (1000 usuários, 25 s) | 72,3 MB | 15,2 MB | **Melhora** |
| Bytes totais recebidos (1000 usuários, 25 s) | 117,4 MB | 93,4 MB (2 processos) | **Melhora** (−20%) |
| Latência p95 com 300 usuários (1 processo) | 245 ms | 256 ms | Igual (dentro da variação) |
| Mensagem direta p95 com 300 usuários | 259 ms | 490 ms | **Piora** |
| Latência p95 com 1000 usuários (1 processo) | 357 ms | 6.460 ms | **Piora** |
| Latência p95 com 1000 usuários (2 processos) | — | 176 ms | **Melhora** frente à v1 (com a ressalva da seção 7) |
| CPU por entrega | 79 a 161 µs | 103 a 200 µs (1 processo); 120 µs (2 processos) | **Piora** (de 24% a 52%) |
| Memória por processo, 1000 usuários | 268 MB | 458 MB | **Piora** (1,7 vez) |
| Reconexão de clientes | 10/10 | 10/10 | Igual |
| Pronto para o tráfego, 1000 usuários | 6.624 ms | 5.764 ms (2 processos) | Igual |

**Leitura.** Com um processo, a v2 gasta mais CPU por mensagem, porque grava cada uma no banco e passa pelo Redis. Ela sustenta cerca de 300 mensagens por segundo, mas não 1000. Com dois processos, a carga é dividida e o p95 cai bem abaixo da v1. Esse ganho de escala só vale depois da correção de presença (seção 7).

---

## 6. Implantação em produção

1. **Backup** antes de qualquer alteração: pasta `/root/backups/ephemeral-v2-20261224-002914` (JSON, pasta de verificações compactada, `ephemeral.env` com permissão 600, arquivos do nginx e da unidade systemd, e `pg_dump` do banco).
2. **Parada e troca de código**: serviço parado às 20:29:44 (Brasília), checkout do branch da v2.
3. **Migração** (`tools/migrate-json-to-pg.cjs`). Primeiro em `--dry-run`, depois de verdade:
   - Salas: 7. Cobranças: 3. Verificações: 34 (31 registros e 3 pastas sem registro, marcadas como "interrompida na versão anterior"). Arquivos: 59 (34 documentos e 25 comprovantes).
   - A migração está marcada como concluída no banco. Por isso o `seedDefaults` não recria a sala de exemplo.
4. **Build** (`./build.sh`): `npm ci`, build do front, unidade systemd, sites nginx com `/media/` e reinício. Serviço de volta às 20:31:25.
5. **Verificações pós-deploy**:
   - `/health`: banco e Redis ok, 7 salas.
   - Journal sem erros desde o reinício.
   - Porta 8080 e socket.io ok. Raiz HTTPS ok.
   - `/media/...` responde 404 para uma sala sem foto (esperado).
   - `/admin` sem token responde 401. Com token responde 200 (o valor do token não aparece aqui).
   - Socket pelo HTTPS, só leitura: a sala verificada aparece em `rooms-snapshot`. Nenhum usuário foi criado em produção.
6. **Teste de interface**: feito no servidor de teste da VPS, com o app local. Cadastro, foto de perfil (salva, servida por `/media` com cache imutável e 304 na revalidação), entrada na sala, mensagem, histórico após sair e voltar. O histórico veio do servidor. Os dados do teste foram removidos ao final.
7. **Correção de inicialização** (commit `56a263a`): produção recebeu a versão `1968da8` às 21:54 (Brasília). Reinício de cerca de 4 s, `/health` ok, sem erros no journal.

---

## 7. Limitações e riscos

1. **Presença por processo (a mais importante).** Salas, participantes, contagens, carência de reconexão e a saída de sala vazia usam estado de memória de cada processo (`lib/realtime.cjs`). Com dois ou mais processos:
   - a lista de participantes mostra só os usuários daquele processo;
   - uma sala efêmera pode ser removida por um processo que não vê os membros que estão no outro;
   - a carência de reconexão só vale no mesmo processo.
   A produção roda com um processo, então isso não afeta o ambiente atual. Os testes de dois processos não verificam presença. A rodada de carga de dois processos mede transporte e persistência, não presença.
2. **Porta 3101 exposta (resolvida em produção).** `HOST` padrão é `0.0.0.0`, e o firewall (ufw) está inativo. Em 23/12, às 22:08 (Brasília), `HOST=127.0.0.1` foi colocado em `/etc/ephemeral.env` e o serviço foi reiniciado. A porta 3101 deixou de responder pelo endereço público. Site, socket.io e o webhook do Mercado Pago continuam pelo nginx, e isso foi verificado depois da mudança. O código mantém o padrão `0.0.0.0`, então outra instalação precisa definir `HOST=127.0.0.1`.
3. **Ambiente de medição compartilhado.** Os números variam (seção 4).
4. **Entradas não confirmadas.** A rodada válida de dois processos teve 998 de 1000 entradas confirmadas. Não investiguei os dois casos.
5. **Durabilidade.** `synchronous_commit` está ligado. Desligá-lo reduziria o p95 para cerca de 227 ms com 300 usuários, mas uma queda poderia perder as últimas mensagens. Não foi adotado.
6. **Crescimento do banco.** Os comprovantes (59 arquivos, cerca de 16 MB) agora são `bytea` no PostgreSQL. Vale acompanhar o tamanho do banco.
7. **Carregamento da descoberta.** Ao recarregar a página, a lista de salas mostra "Nenhuma sala… por perto" por cerca de 1 s, até o socket conectar. Não medi a v1 nesse ponto.

---

## 8. Próximos passos sugeridos

1. **Presença no Redis** (pré-requisito para mais de um processo). Depois, repetir a carga com dois processos e incluir testes de participantes, de contagem e de remoção de sala vazia entre processos.
2. **Investigar as duas entradas não confirmadas** da rodada de dois processos.
3. **Decidir sobre `synchronous_commit`**: durabilidade ou latência.
4. **Acompanhar** o journal, o `/health` e o tamanho do banco nas primeiras semanas.

---

## 9. Como reproduzir

Todos os testes usam o banco `ephemeral_test` e o Redis db 1. Não rode nada disso contra a base de produção.

- **Suítes funcionais da v2**: para cada suíte, `BACKEND=v2 TEST_DATABASE_URL=... TEST_REDIS_URL=... node tools/<suíte>.cjs`. As suítes são `integration-check`, `lancamento-check`, `limits-check`, `pix-check`, `pricing-check`, `verification-check` e `mp-check`.
- **Suíte da v2**: `node tools/v2-check.cjs` com as mesmas variáveis.
- **Inicialização simultânea**: `ROUNDS=30 TEST_DATABASE_URL=... node tools/init-race-check.cjs`.
- **Carga**: `tools/load-test.cjs` com `BACKEND=v2`, `USERS`, `ROOMS`, `DURATION_S`, `SERVERS`, `PG_POOL_MAX` e as URLs de teste. Os resultados brutos e os scripts de bancada (`load-run.sh`) ficam na VPS, em `/opt/ephemeral-bench/`, fora do repositório.

---

## 10. Decisões tomadas sem perguntar

- **Commits**: sem identificação de modelo no trailer (`Co-Authored-By: Claude <noreply@anthropic.com>`), conforme a regra do projeto.
- **Suítes corrigidas nas duas versões**, para que a comparação use as mesmas regras.
- **`PG_POOL_MAX` 40** como padrão, com base na medição da seção 4.
- **Correção de inicialização aplicada em produção** com reinício de cerca de 4 s, mesmo sendo um processo só, para que a produção rode o mesmo código do branch.
- **Presença não migrada nesta etapa**: é uma mudança grande no núcleo do tempo real. Fica como decisão para você (seção 8).
