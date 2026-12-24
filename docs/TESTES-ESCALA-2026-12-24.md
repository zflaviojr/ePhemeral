# Testes de carga, estresse e uso em escala (24/12/2026)

Branch `grande-mudanca-arq-redis-bullmq-db-v1`. Os testes rodaram na VPS (4 vCPU, 8 GB), com o cliente de teste na mesma máquina e a produção no ar o tempo todo (`/health` conferido antes e depois de cada rodada). Só o banco `ephemeral_test` e o Redis db 1 foram usados. Nenhum teste tocou o banco ou o Redis de produção. Os resultados brutos (JSON) ficam em `/opt/ephemeral-bench/results/` na VPS.

## Versões comparadas

- **Original**: o que está em produção hoje (commit `3e18c76`, presença no Redis).
- **Primeira correção**: grava a privada como pendente antes de conferir quem está online, e marca como entregue depois de emitir. Gerou duplicatas e perdas sob carga. Descartada.
- **Final (candidata, `c929d15`)**: envio igual ao original. Quando a pessoa volta, uma varredura cinco segundos depois entrega as privadas que ficaram pendentes. Não publicada.
- **Corrigida (`b2f3d4e`, publicada em 24/12)**: na volta, as privadas pendentes saem em lotes de 100 até a fila esvaziar, sem repetir nenhuma (seção 10). Em produção desde as 13:22 de Brasília (seção 11).

As seções 1 a 6 medem a candidata, antes da correção da seção 10. Os números da corrigida estão nas seções 10 e 11.

## 1. Funcional e integração

| Teste | Original | Final |
|---|---|---|
| Bateria (9 suítes) | 9 de 9 | 9 de 9 |
| Expiração das mensagens de sistema (10 min) | 6 de 6 | 6 de 6 |

Salas com um processo, 60 s (o caminho de sala é o mesmo nas três versões):

- 150 usuários (50 fixos): 157.950 de 157.950 entregas, 0 duplicatas, 0 fora de ordem, 550 de 550 privadas. Latência da sala p50/p95/p99: 115/628/985 ms. Falhou só o p95 das privadas (1,0 s, limite de 1 s, por 2 ms). 16 de 17.
- 300 usuários (90 fixos): 143.730 de 143.730 entregas, 0 duplicatas, 218 de 218 privadas, 0 erros do servidor. p95: sala 4,9 s, entrada 13,6 s, privada 9,0 s. CPU de 49 s em 60 s. 14 de 17.

## 2. Mensagens de sistema por 10 minutos

O servidor já guardava essas mensagens por 10 min (`MESSAGE_TTL_MS`). A tela, porém, escondia "entrou", "saiu" e o aviso de privada em 10 s e 15 s. Agora as três ficam 10 min, como as mensagens dos usuários, com desaparecimento suave de 0,8 s (`src/components/features/ChatRoom.tsx`). Publicada em produção em 24/12/2026, às 13:22 (Brasília), junto com a correção das privadas (seção 11).

## 3. Privadas com 300 usuários: rodadas realistas

Cerca de 250 privadas por segundo, 60 s, 30% dos destinatários offline por 40 s, espera final de 60 s. Três rodadas por versão para a original e a final.

| Versão | Offline perdidas | Online perdidas | Duplicatas | p50 online (ms) | p95 online (ms) | p99 online (ms) |
|---|---|---|---|---|---|---|
| Original | 1 de 2.584, 3 de 2.794, 5 de 2.389 (9 de 7.767) | 11, 50, 28 | 0, 0, 0 | 100, 206, 98 | 728, 2.421, 2.559 | 1.173, 3.749, 3.934 |
| Primeira correção (1 rodada) | 0 de 3.129 | 11 | 7 | 118 | 1.213 | 1.713 |
| Final | 0 de 2.770, 0 de 2.958, 0 de 2.953 (0 de 8.681) | 49, 13, 9 | 0, 0, 0 | 161, 55, 53 | 3.410, 465, 558 | 4.289, 842, 1.829 |

Leitura: a versão final eliminou as perdas de privada offline nesse cenário (9 perdidas em 7.767 na original, 0 em 8.681 na final) e não teve duplicatas. As perdas online (9 a 49 por rodada) aparecem nas três versões: são mensagens enviadas no instante em que o destinatário caiu, e o servidor as marcou como entregues sem que chegassem. Um máximo de cerca de 42 s apareceu em rodadas das três versões. Não investiguei a origem desse máximo.

## 4. Privadas com 300 usuários: rodadas saturadas

Cerca de 1.700 privadas por segundo, 60 s, espera final de 120 s. Acima da capacidade de um processo, por isso serve para achar o limite, não para medir o uso normal.

| Versão | Online perdidas (de) | Offline perdidas (de) | Duplicatas | Erros internos | Eco ausente | p50 (s) | p95 (s) |
|---|---|---|---|---|---|---|---|
| Original (2 rodadas) | 84 (63.348), 103 (54.699) | 114 (14.303), 266 (16.107) | 0, 0 | 0, 0 | 0, 0 | 30,5 e 20,8 | 91,5 e 27,5 |
| Primeira correção (1 rodada) | 5.466 (61.252) | 819 (14.242) | 48 | 0 | 6.271 | 71,1 | 126,4 |
| Final (2 rodadas) | 117 (55.736), 79 (77.169) | 6 (11.940), 560 (16.806) | 0, 0 | 45, 0 | 45, 0 | 52,0 e 4,4 | 70,1 e 6,3 |

Leitura:

- A primeira correção piorou claramente sob saturação: quase 9% das privadas online não chegaram e apareceram 48 duplicatas. Não deve ser publicada.
- A versão final ficou perto da original nas perdas online (79 a 117, contra 84 e 103).
- As perdas offline no saturado não foram resolvidas pela versão final. O máximo de pendentes por destinatário chegou a 190 e 245, e o servidor entrega no máximo 100 por reconexão. O resto espera a próxima conexão e expira em 10 min. Provavelmente é isso que causa a maior parte das perdas offline nesse cenário.
- Na rodada final com 45 erros internos, o número de eco ausente bate exatamente com o de erros: a mensagem não foi gravada, então o remetente não recebeu o eco. Foi a única rodada com erro desse tipo, e não sei ainda se é a espera pelo banco sob carga ou algo da versão final.

## 5. Cargas de sala: 1000 e 2000 usuários

Tráfego de 30 s, uma mensagem de sala por usuário por segundo, uma privada a cada três mensagens, espera final de 30 s. Na métrica de uso, só contam mensagens de usuário (texto `t:`), sem os avisos de entrada e saída.

| Caso | Versão | Rodada | Mensagens de uso entregues | p50 (ms) | p95 (ms) | p99 (ms) | CPU do servidor (s) | Erros internos |
|---|---|---|---|---|---|---|---|---|
| 1000 usuários, 2 processos | Original | A | 100% | 397 | 2.416 | 2.855 | 56,0 | 0 |
| 1000 usuários, 2 processos | Original | B | 100% | 1.116 | 2.704 | 3.225 | 65,2 | 0 |
| 1000 usuários, 2 processos | Primeira correção | A | 100% | 9.852 | 14.488 | 15.114 | 85,3 | 0 |
| 1000 usuários, 2 processos | Primeira correção | B | 100% | 908 | 3.591 | 4.696 | 66,7 | 0 |
| 1000 usuários, 2 processos | Final | A | 100% | 5.493 | 7.225 | 7.931 | 65,9 | 0 |
| 1000 usuários, 2 processos | Final | B | 100% | 308 | 979 | 1.164 | 61,7 | 0 |
| 1000 usuários, 1 processo | Final | A | 99,1% | 11.138 | 22.513 | 23.612 | 60,3 | 260 |
| 2000 usuários, 2 processos | Final | A | 100% | 18.928 | 24.762 | 25.665 | 105,0 | 0 |
| 2000 usuários, 2 processos | Primeira correção | A (sem espera final) | 48,3% na janela | 13.891 | 20.626 | 22.844 | 65,3 | 1.614 |

Leitura:

- Com 1000 usuários e dois processos, todas as mensagens de uso chegaram dentro da espera final, nas três versões, mas a latência varia muito de uma rodada para outra. A mediana foi de 0,3 s em algumas rodadas e chegou a 5 a 10 s em outras, com o mesmo código. Com duas rodadas por versão, não há diferença confiável de latência entre original e final.
- Com 1000 usuários e um processo, 99,1% das mensagens chegaram. Os 0,9% que faltaram são os 260 envios recusados pelo banco, cada um deixaria de chegar aos 10 membros da sala. O timeout ao conectar no pool de conexões é a causa dos erros.
- Com 2000 usuários e dois processos, todas as mensagens chegaram na espera final, mas a latência mediana foi de 19 s. Com esse atraso, o nível já não serve para um chat.

## 6. Atraso do consumidor do stream (1000 usuários, 2 processos)

O adaptador do socket.io guarda as mensagens em um stream do Redis, com retenção de cerca de 10.000 entradas (uns 8 s com a taxa destes testes). Se um processo ficar mais que isso para trás, perde mensagens sem erro. Foram medidas três rodadas da versão final, com registro do atraso de cada lote. O atraso máximo por lote ficou entre 0,8 e 1,3 s, nenhum lote passou de 5 s, e a entrega de mensagens de uso foi de 100% nas três. As rodadas lentas (mediana de 5 a 10 s) não se repetiram com a medição ligada, então a hipótese de perda silenciosa por esse limite não foi confirmada. Fica como risco a tratar.

## 7. Problemas conhecidos, sem correção

- **Encerramento sob carga**: ao desligar com muitos sockets, o servidor pode registrar `ClientClosedError` ou erro de pool encerrado e sair com código 1. Só aparece no encerramento dos testes. A causa é a ordem de desligamento em `server.cjs`.
- **Privada e queda no meio do envio**: sem confirmação do cliente, a mensagem pode se perder se o destinatário cair logo depois da emissão. Veja a seção 3.
- **Pendentes acima de 100**: corrigido na seção 10. Antes, a entrega parava em 100 por gatilho (a volta e a varredura de 5 s).
- **Conexões do banco**: pool de 40 conexões por processo e timeout de 5 s. Sob carga, a espera por conexão vira erro interno no envio.
- **Verificação de presença**: cada privada consulta a presença por uma ida ao Redis, mesmo com um processo. Candidata a otimização junto com a confirmação do cliente.

## 8. Decisões pendentes

1. Confirmação do cliente para privadas. Sem ela, a perda online de cerca de 0,1% sob saturação continua. A perda offline já ficou em zero com a correção da seção 10.
2. Definir limites de capacidade por processo (conexões do banco, timeout) e uma contenção de carga acima de cerca de 1000 usuários por processo.
3. Corrigir a ordem de desligamento para eliminar o erro fatal no encerramento sob carga.

## 9. Limites deste teste

- Uma única VPS, com cliente, servidor e produção dividindo 4 vCPU. Os números são piores que os de um servidor dedicado e não incluem a latência real entre as regiões do Brasil.
- Os cenários de privadas (250 a 1.700 por segundo com 300 usuários) são de estresse, bem acima do uso típico. Mostram limites, não a experiência normal.
- A variação entre rodadas do mesmo código é grande. Com duas ou três rodadas por versão, as diferenças de latência entre original e final não são conclusivas.

## 10. Correção da fila de privadas pendentes (mesmo dia)

**Causa.** Na volta, a pessoa recebia no máximo 100 privadas pendentes por gatilho. Havia dois gatilhos: a volta e a varredura de 5 s que roda depois dela. Quem voltava com mais de 200 pendentes perdia o resto, a menos que reconectasse de novo. As mensagens expiram 10 min depois do envio.

**Teste de volume** (`tools/dm-fila-check.cjs`): 250 privadas pendentes para uma pessoa offline, enviadas por 10 remetentes.

| Versão | Recebidas na volta | Quando chegam | Repetidas | Fila depois da volta |
|---|---|---|---|---|
| Candidata anterior | 200 de 250 | 100 em 0 s e 100 em 5 s | 0 | 50 esperando a próxima volta |
| Corrigida | 250 de 250 | 250 em 0 s | 0 | vazia |

**Correção** (`lib/realtime.cjs`, `lib/db.cjs`). A entrega repete em lotes de 100 até a fila esvaziar. Antes de cada lote, confere se a pessoa segue online. Cada lote é marcado como entregue por um `UPDATE` que devolve só as mensagens que ele mesmo marcou (`AND delivered = FALSE RETURNING id`), e só essas são enviadas. Assim, duas entregas simultâneas (volta e varredura, ou dois processos) não mandam a mesma mensagem duas vezes.

**Bateria funcional** (cópia da VPS, 10 suítes, incluindo o teste de volume): 9 passaram na primeira rodada. A `integration-check` falhou num único teste de 200 ms (envio para sala em que a pessoa não está), que o código alterado não toca. Rodada isolada: 3 de 3 passaram. A causa exata da falha isolada não foi identificada.

**Saturadas** (300 usuários, cerca de 1.700 privadas por segundo, 60 s, espera final de 120 s):

| Versão | Rodada | Online perdidas (de) | Offline perdidas (de) | Duplicatas | Erros internos | p50 online (s) | p95 online (s) | CPU (s) | Fila máxima por pessoa |
|---|---|---|---|---|---|---|---|---|---|
| Corrigida | 1 | 75 (75.482) | 0 (14.439) | 0 | 0 | 20,1 | 27,4 | 61,0 | 237 |
| Corrigida | 2 | 66 (72.176) | 0 (17.973) | 0 | 0 | 7,7 | 12,7 | 64,9 | 236 |
| Corrigida | 3 | 86 (57.856) | 0 (14.011) | 0 | 0 | 32,7 | 51,9 | 63,0 | 191 |
| Corrigida, 2 processos | 1 | 72 (61.767) | 0 (13.948) | 0 | 0 | 19,7 | 31,2 | 99,4 | 208 |
| Candidata anterior | 1 e 2 | 117 (55.736) e 79 (77.169) | 6 (11.940) e 560 (16.806) | 0 | 45 e 0 | 52,0 e 4,4 | 70,1 e 6,3 | 60,3 | 190 e 245 |
| Original | 1 e 2 | 84 (63.348) e 103 (54.699) | 114 (14.303) e 266 (16.107) | 0 | 0 | 30,5 e 20,8 | 91,5 e 27,5 | 62,4 e 61,3 | 214 e 189 |

Totais: a versão corrigida perdeu 0 de 60.371 privadas offline e 299 de 267.281 online (0,11%). A candidata anterior perdeu 566 de 28.746 offline (1,97%) e 196 de 132.905 online (0,15%). A original perdeu 380 de 30.410 offline (1,25%) e 187 de 118.047 online (0,16%).

**Realistas** (300 usuários, cerca de 250 privadas por segundo, 60 s, espera final de 60 s):

| Versão | Rodada | Online perdidas (de) | Offline perdidas (de) | p50 online (ms) | p95 online (ms) |
|---|---|---|---|---|---|
| Corrigida | 1 | 17 (11.014) | 0 (2.854) | 114 | 1.507 |
| Corrigida | 2 | 15 (10.908) | 0 (3.112) | 35 | 731 |
| Candidata anterior | 1, 2 e 3 | 49 (11.690), 13 (11.333) e 9 (11.421) | 0 (2.770), 0 (2.958) e 0 (2.953) | 161, 55 e 53 | 3.410, 465 e 558 |
| Original | 1, 2 e 3 | 11 (12.772), 50 (11.399) e 28 (13.229) | 1 (2.584), 3 (2.794) e 5 (2.389) | 100, 206 e 98 | 728, 2.421 e 2.559 |

A perda offline ficou em zero nas duas rodadas corrigidas (0 de 5.966). A perda online ficou entre 0,1% e 0,15%, como nas outras versões. A latência varia muito de uma rodada para outra, com ou sem a correção.

**Rajada.** O teste de rajada envia 40 mensagens aceitas de um socket para um destinatário online e conta quantas chegam em 3 s. Ficou entre 9 e 40 nas saturadas e entre 36 e 40 nas realistas. Pelo que o teste mede, não é perda: cada socket processa uma mensagem por vez, e cada inserção espera o banco, então parte chega depois dos 3 s. Não medi isso separadamente.

**Métrica de tempo.** `tempoAteChegarNaVolta` no relatório mede do envio até a chegada, para quem estava offline. Inclui o tempo offline, então não mostra o atraso depois da volta. Para isso serve o teste de volume.

**Ficou em aberto.** Confirmação do cliente para privadas, limite de conexões do banco (pool de 40 por processo) e ordem de desligamento sob carga.

## 11. Publicação em produção (mesmo dia)

Em 24/12/2026, às 13:22 (Brasília), a VPS passou do commit `3e18c76` para o `b2f3d4e`. O checkout de `/opt/ephemeral` avançou por fast-forward e o `build.sh` rodou na sequência normal: `npm ci`, build do front, unidade systemd e nginx (iguais ao que o script escreve), reinício do `ephemeral-backend`. Não há migração de banco: a mudança no banco é só o `UPDATE` de `markDMsDelivered`, sem alterar o esquema.

- **Antes**: `/health` com banco e Redis ok, 1 socket, sem FATAL na última hora. Os arquivos de lib têm md5 iguais aos testados na bancada (`realtime.cjs`, `db.cjs`, `config.cjs`).
- **Depois**: serviço e nginx ativos. O site na porta 8080 responde 200 e serve o bundle novo (`index-CodIGaDS.js`; antes, `index-d0-sBSX8.js`). `/health` com banco e Redis ok, socket.io respondendo, e nenhum FATAL nem linha de erro no journal desde o reinício.
- **Não testado em produção**: o fluxo funcional. Para não gravar dados de teste no banco de produção, a conferência foi só de saúde e de bundle. A tela de 10 minutos foi conferida pelo código e pelo build, não pelo navegador.
- **Arquivos**: backup do front anterior em `/root/backups/dist-antes-3e18c76-20261224172141`; log do deploy em `/root/deploy-b2f3d4e-20261224172200.log`.
- **Para voltar**: no checkout `/opt/ephemeral`, `git checkout 3e18c76` e rodar `./build.sh`.
