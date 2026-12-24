# Relatório: migração v2 (PostgreSQL, Redis e BullMQ)

- **Branch**: `grande-mudanca-arq-redis-bullmq-db-v1` (commit `3e18c76`). As medições da migração usaram `1968da8`; as da presença usaram `4c2a8c8` e `3e18c76`.
- **Versão anterior**: tag `v1.3.0-stable-pre-redis` (commit `5683678`, branch `psp-pagseguro`)
- **Data**: 23/12/2026 (horário de Brasília)
- **Ambiente de medição**: VPS com 4 vCPU e 8 GB de RAM, compartilhada com nginx, PostgreSQL, Redis e outros serviços. O gerador de carga roda no mesmo host, então os números absolutos variam de uma rodada para outra.

---

## 1. Resumo

- **Em produção**: a v2 está no ar desde 23/12/2026, das 20:29 às 20:31 (parada de cerca de 1 min 40 s para a migração e o build). Às 21:54 entrou a correção de inicialização (seção 3), com reinício de cerca de 4 s.
- **Funcional**: a v2 passou em todas as suítes corrigidas (135 de 135) e na suíte própria da v2 (13 de 13). A versão anterior, com as mesmas suítes corrigidas, passou em 134 de 135. A diferença é real: ela grava a verificação com atraso.
- **Desempenho com um processo (o que roda em produção)**: com 300 usuários, a v2 fica no mesmo nível da v1 no p95 (256 ms contra 245 ms). Com 1000 remetentes, ela satura um núcleo e o p95 vai a 6,5 s, contra 357 ms da v1.
- **Desempenho com dois processos**: uma rodada, com 1000 usuários, deu p95 de 176 ms e 104% de entrega. Esse número não se repetiu. Nas três rodadas feitas depois da presença no Redis, o p95 ficou entre 446 e 694 ms. Na mesma bancada, a versão anterior ficou entre 897 e 2.456 ms (seção 4.1).
- **Ganhos**: mensagens gravadas antes de serem transmitidas, dados que sobrevivem a reinício, 20% menos bytes recebidos com 1000 usuários e lista de salas enviada 5 vezes menor.
- **Pioras**: mais CPU por entrega (de 24% a 52%) e mais memória (de 1,7 a 2,2 vezes por processo). Esses números são da v2 antes da presença no Redis. Com a presença, o CPU por entrega ficou igual, dentro da variação, mas a coleta de lixo subiu cerca de 1 ponto percentual no perfil (seção 4.1).
- **Presença**: resolvida nesta etapa. Participantes, contagens, carência, inatividade e saída de sala vazia ficam no Redis e valem para todos os processos (seção 7, item 1). Publicada em produção em 23/12/2026, às 23:18 (Brasília), com um processo (seção 6, item 8).

---

## 2. O que mudou

- **Persistência**: salas, mensagens, perfis, imagens, cobranças, verificações e comprovantes vão para PostgreSQL 16 (`lib/db.cjs`). O formato antigo (JSON e pasta `verifications/`) é importado com `tools/migrate-json-to-pg.cjs`.
- **Tempo real entre processos**: adapter do socket.io sobre Redis (`@socket.io/redis-streams-adapter`) e `connectionStateRecovery` de 2 min. A mensagem é gravada antes de ser transmitida; sem mídia, é um único INSERT.
- **Filas BullMQ** no mesmo Redis: `verify` (OCR), `report` (e-mail) e `mp` (confirmações do Mercado Pago).
- **Presença no Redis** (`lib/presence.cjs`): participantes, contagens por sala, carência de reconexão, inatividade e sala vazia ficam no Redis, com operações atômicas em Lua. Vale para todos os processos.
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
- **Presença entre processos** (`presence-check`, criada nesta etapa): 30 de 30 no código novo. No código anterior (`4c2a8c8`), 22 de 30. As 8 falhas são todas as verificações entre processos, o que confirma o problema que a presença no Redis resolve.
- **Bateria final** (código `3e18c76`): `v2-check` 13/13, `presence-check` 30/30, `integration-check` 17/17, `lancamento-check` 21/21, `limits-check` 14/14, `pix-check` 14/14, `pricing-check` 27/27, `verification-check` 15/15 e `mp-check` 27/27. Nenhuma falha. Uma rodada da `verification-check`, numa bateria anterior, falhou em duas verificações de temporização. Ela passou quando rodou sozinha, em três repetições e na bateria final.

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

**Atenção ao p95 de 176 ms (dois processos, 1000 usuários).** Esse número não se repetiu. Nas rodadas da seção 4.1, com a mesma carga, a versão anterior à presença ficou entre 897 e 2.456 ms, e a nova ficou entre 446 e 694 ms. Não encontrei a causa da diferença para a rodada de 176 ms. Por isso, a seção 4.1 é a referência para dois processos.

### 4.1 Presença no Redis: antes e depois

**Método.** Mesmo dia e mesma bancada. "Antes" é o commit `4c2a8c8`, com a presença em memória; "depois" é o `3e18c76`, com a presença no Redis. Cada cenário usa `tools/load-test.cjs` com a mesma carga para as duas versões, em variantes que só mudam o registro do log do servidor ou o perfil de CPU. Os cenários de dois processos e de 300 usuários têm três rodadas por versão. O cenário de um processo com 1000 usuários é saturado nas duas versões e tem mais rodadas.

**Dois processos, 1000 usuários** (três rodadas por versão):

| Métrica | Antes | Depois |
| :--- | :---: | :---: |
| Latência p95 (ms) | 1.852; 2.456; 897 (mediana 1.852) | 557; 446; 694 (mediana 557) |
| Entrega (%) | 104,1; 104,0; 104,0 | 104,1; 104,1; 104,2 |
| Entradas confirmadas (de 1.000) | 993; 994; 995 | 1.000; 997; 1.000 |
| CPU por entrega (µs) | 136; 134; 128 | 133; 130; 137 |

**Um processo, 300 usuários** (três rodadas por versão):

| Métrica | Antes | Depois |
| :--- | :---: | :---: |
| Latência p95 (ms) | 2.380; 103; 978 (mediana 978) | 430; 97; 208 (mediana 208) |
| CPU por entrega (µs) | 234; 186; 214 | 227; 181; 201 |

Sem piora. A variação é grande: a mesma versão foi de 103 ms a 2.380 ms.

**Um processo, 1000 usuários** (saturado nas duas versões):

- Antes: p95 de 342, 2.731, 3.680 e 2.896 ms, e de 2.032 e 8.761 ms em duas rodadas com perfil. Mediana de 2.813 ms em seis rodadas.
- Depois: p95 de 2.292, 4.996, 8.548 e 8.177 ms, mais 446, 7.369 e 3.194 ms em rodadas com log completo do servidor, e 1.840 e 2.714 ms em duas rodadas com perfil. Mediana de 3.194 ms em nove rodadas.

A diferença não é estatisticamente significativa (teste de Welch, t ≈ 0,65). Em duas rodadas de latência alta, a entrega caiu para 87,5% e 89,7%, porque as mensagens não chegaram dentro da janela de medição. Isso indica atraso, mas não verifiquei mensagem por mensagem.

**Perfil de CPU** (um processo, 1000 usuários, duas rodadas por versão):

- Tempo total de CPU do servidor: 31.963 e 32.934 ms antes; 32.551 e 34.319 ms depois. A média ficou cerca de 3% maior, e a diferença entre as duas rodadas antigas já era de 3%.
- Presença (`lib/presence.cjs`): 133 e 183 ms, ou 0,4% a 0,5% do tempo total.
- Maior custo nas duas versões: `writev` (envio pelo socket), entre 33% e 35%.
- Coleta de lixo: 782 e 985 ms antes (2,4% a 3,0% do total); 1.133 e 1.432 ms depois (3,5% a 4,2%). Subiu cerca de 1 ponto percentual, e não identifiquei a causa.

**Limites desta medição.**

- Três rodadas por versão no cenário de dois processos. A diferença de latência é grande, mas a amostra é pequena.
- Boa parte dos `not_in_room` vem do gerador de carga, que começa os remetentes antes de todos os usuários entrarem nas salas. Não indica erro do servidor. A entrada em sala agora passa pelo Redis antes da resposta, então fica um pouco mais lenta, o que alarga essa janela.
- Um erro apareceu no log do servidor numa rodada com a presença nova (seção 7, item 8).

**Conclusão.** Não encontrei piora de CPU que os dados sustentem: a presença custa menos de 1% do tempo do servidor. Com dois processos, a presença nova deu latência menor nas rodadas medidas, o que precisa de mais rodadas para ser confirmado. A única piora sem explicação é a coleta de lixo, cerca de 1 ponto percentual.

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
| Latência p95 com 1000 usuários (2 processos) | 357 ms (1 processo) | 557 ms (mediana de 3 rodadas, seção 4.1) | Igual dentro da variação |
| CPU por entrega | 79 a 161 µs | 103 a 200 µs (1 processo); 120 µs (2 processos) | **Piora** (de 24% a 52%) |
| Memória por processo, 1000 usuários | 268 MB | 458 MB | **Piora** (1,7 vez) |
| Reconexão de clientes | 10/10 | 10/10 | Igual |
| Pronto para o tráfego, 1000 usuários | 6.624 ms | 5.764 ms (2 processos) | Igual |

**Presença no Redis, antes e depois** (mesma bancada, detalhes na seção 4.1):

| Indicador | Antes (`4c2a8c8`) | Depois (`3e18c76`) | Efeito |
| :--- | :---: | :---: | :--- |
| Presença entre processos (`presence-check`) | 22 de 30 | 30 de 30 | **Melhora** |
| Latência p95, 1000 usuários, 2 processos (mediana) | 1.852 ms | 557 ms | **Melhora** (3 rodadas por versão) |
| Entradas confirmadas, 1000 usuários, 2 processos | 993 a 995 de 1.000 | 997 a 1.000 de 1.000 | **Melhora** (3 rodadas por versão) |
| Latência p95, 300 usuários, 1 processo (mediana) | 978 ms | 208 ms | Sem piora (variação grande) |
| Latência p95, 1000 usuários, 1 processo, saturado (mediana) | 2.813 ms | 3.194 ms | Sem diferença significativa |
| CPU por entrega, 2 processos (mediana) | 134 µs | 133 µs | Igual |
| CPU da presença no servidor (perfil) | — | 0,4% a 0,5% | Pequeno |
| Coleta de lixo no perfil (% do tempo) | 2,4% a 3,0% | 3,5% a 4,2% | **Piora** de cerca de 1 ponto, causa não identificada |

**Leitura.** Com um processo, a v2 gasta mais CPU por mensagem, porque grava cada uma no banco e passa pelo Redis. Ela sustenta cerca de 300 mensagens por segundo, mas não 1000. A presença no Redis corrige o comportamento entre processos e não piorou latência nem CPU por entrega, exceto pela coleta de lixo. Com dois processos, a latência ficou na mesma faixa da v1 com um processo. A vantagem de escala ainda não está medida com clareza: isso pede mais rodadas com dois processos.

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
8. **Presença no Redis** (commit `3e18c76`), em 23/12/2026, às 23:18 (Brasília):
   - Backup em `/root/backups/presenca-redis-20261224-031811`: commit anterior, `ephemeral.env` com permissão 600, unidade systemd e `pg_dump` (17 MB).
   - Avanço do checkout de `4c2a8c8` para `3e18c76` com `git merge --ff-only`. Não há mudança de dependências, então não rodei `npm ci`.
   - Reinício do serviço, que voltou ativo com resultado `success`.
   - Verificações: `/health` com banco e Redis ok; porta 3101 só em `127.0.0.1`; journal sem erros; HTTPS raiz 200; socket.io pelo HTTPS, só leitura, recebeu `rooms-snapshot`. Nenhum usuário foi criado.
   - No desligamento, dois usuários entraram em carência de 120 s para voltar às salas (`Desconectado, carência de 120 s`). Uma reconexão dentro desse prazo gera o registro `Reconectou antes da expiração`, e ele não aparece no journal depois do reinício. Passados os 120 s, o Redis não tinha carência pendente e nenhuma sala tinha membros de presença. Um cliente que reconecta reanuncia a identidade e entra de novo na sala ativa (`src/hooks/useEphemeralStore.ts`). Não confirmei com os dois usuários.
   - Reversão: `git reset --hard 4c2a8c8` e reinício do serviço.

---

## 7. Limitações e riscos

1. **Presença (resolvida nesta etapa).** Salas, participantes, contagens, carência de reconexão, inatividade e a saída de sala vazia ficam no Redis (`lib/presence.cjs`) e valem para todos os processos. Limites que continuam:
   - quem fecha uma aba numa sala, tendo outra aba conectada fora dela, continua listado até sair por inatividade (10 min). Isso já existia antes;
   - um processo sem sinal de vida por mais de 30 s é dado como caído pelos outros, e os sockets dele entram em carência. Quando ele volta, restabelece a presença dos próprios sockets;
   - a atividade é gravada no Redis em lotes de 1 s, então a inatividade pode demorar até 1 s a refletir um evento recente.
   O `presence-check` testa a presença entre dois processos (30 verificações). A seção 4.1 mede latência, entrega e CPU com dois processos, mas não compara contagens de presença sob carga.
2. **Porta 3101 exposta (resolvida em produção).** `HOST` padrão é `0.0.0.0`, e o firewall (ufw) está inativo. Em 23/12, às 22:08 (Brasília), `HOST=127.0.0.1` foi colocado em `/etc/ephemeral.env` e o serviço foi reiniciado. A porta 3101 deixou de responder pelo endereço público. Site, socket.io e o webhook do Mercado Pago continuam pelo nginx, e isso foi verificado depois da mudança. O código mantém o padrão `0.0.0.0`, então outra instalação precisa definir `HOST=127.0.0.1`.
3. **Ambiente de medição compartilhado.** Os números variam (seção 4).
4. **Entradas não confirmadas.** A rodada de dois processos da seção 4 teve 998 de 1000 entradas confirmadas. Na comparação da seção 4.1, a versão anterior confirmou de 993 a 995 de 1000, e a nova confirmou de 997 a 1000. Não investiguei as causas.
5. **Durabilidade.** `synchronous_commit` está ligado. Desligá-lo reduziria o p95 para cerca de 227 ms com 300 usuários, mas uma queda poderia perder as últimas mensagens. Não foi adotado.
6. **Crescimento do banco.** Os comprovantes (59 arquivos, cerca de 16 MB) agora são `bytea` no PostgreSQL. Vale acompanhar o tamanho do banco.
7. **Carregamento da descoberta.** Ao recarregar a página, a lista de salas mostra "Nenhuma sala… por perto" por cerca de 1 s, até o socket conectar. Não medi a v1 nesse ponto.
8. **Erro único no log de carga.** Uma rodada de carga com a presença nova (um processo, 1000 usuários) registrou um erro no log do servidor. Não se repetiu em sete rodadas com log completo gravado, e a causa não foi identificada. Hipóteses ainda não confirmadas: um encerramento concorrente logo após a rajada de sondagem, ou um erro em um handler do socket.io.

---

## 8. Próximos passos sugeridos

1. **Confirmar o ganho com dois processos**: mais rodadas por versão (hoje são três), para separar o efeito da presença da variação da bancada.
2. **Investigar a coleta de lixo** a mais no perfil (seção 4.1), com perfil de memória ou de alocações.
3. **Corrigir o gerador de carga**: começar os remetentes só depois que cada usuário confirmar a entrada na sala. Assim `not_in_room` deixa de contaminar a entrega.
4. **Investigar as entradas não confirmadas** (seção 7, item 4) e o erro único do log (seção 7, item 8), se ele voltar.
5. **Decidir sobre `synchronous_commit`**: durabilidade ou latência.
6. **Acompanhar** o journal, o `/health`, o tamanho do banco e as salas de presença nas primeiras semanas.

---

## 9. Como reproduzir

Todos os testes usam o banco `ephemeral_test` e o Redis db 1. Não rode nada disso contra a base de produção.

- **Suítes funcionais da v2**: para cada suíte, `BACKEND=v2 TEST_DATABASE_URL=... TEST_REDIS_URL=... node tools/<suíte>.cjs`. As suítes são `integration-check`, `lancamento-check`, `limits-check`, `pix-check`, `pricing-check`, `verification-check` e `mp-check`.
- **Suíte da v2**: `node tools/v2-check.cjs` com as mesmas variáveis.
- **Presença entre processos**: `node tools/presence-check.cjs` com as mesmas variáveis de teste. Ele sobe dois processos nas portas 3511 e 3512, com schema próprio, e usa tempos curtos de carência e de inatividade (`DISCONNECT_GRACE_MS`, `INACTIVITY_MS`).
- **Inicialização simultânea**: `ROUNDS=30 TEST_DATABASE_URL=... node tools/init-race-check.cjs`.
- **Carga**: `tools/load-test.cjs` com `BACKEND=v2`, `USERS`, `ROOMS`, `DURATION_S`, `SERVERS`, `PG_POOL_MAX` e as URLs de teste. Os resultados brutos e os scripts de bancada (`load-run.sh`) ficam na VPS, em `/opt/ephemeral-bench/`, fora do repositório. O perfil de CPU usa `prof-load.sh`, e os perfis ficam em `/opt/ephemeral-bench/prof/`.

---

## 10. Decisões tomadas sem perguntar

- **Commits**: sem identificação de modelo no trailer (`Co-Authored-By: Claude <noreply@anthropic.com>`), conforme a regra do projeto.
- **Suítes corrigidas nas duas versões**, para que a comparação use as mesmas regras.
- **`PG_POOL_MAX` 40** como padrão, com base na medição da seção 4.
- **Correção de inicialização aplicada em produção** com reinício de cerca de 4 s, mesmo sendo um processo só, para que a produção rode o mesmo código do branch.
- **Presença migrada nesta etapa**: você pediu a mudança neste branch, e a publicação só depois dos testes com dois processos. Publiquei em produção depois que o `presence-check` e a bateria da v2 passaram, com backup e plano de volta (seção 6, item 8).
- **176 ms fora da referência**: a medição de uma rodada não se repetiu. Mantive o número na seção 4, marcado, e a comparação nova está na seção 4.1.
