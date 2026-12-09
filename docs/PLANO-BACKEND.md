# Plano de melhorias do backend (ePhemeral)

Próximos passos para `server.cjs` e a camada de socket do cliente
(`src/hooks/useEphemeralStore.ts`). Itens ordenados por prioridade.

## Fase 1: Robustez (baixo esforço)

1. **Verificar sala antes de enviar.** `send-message` deve checar se a sala existe e se o socket entrou nela. Hoje qualquer cliente cria entradas em `messages[]` para IDs arbitrários.
2. **Identidade do remetente no servidor.** Usar `socket.userId` (definido no `join-room`) em vez de `senderId` do payload.
3. **Limites de taxa e de tamanho.** Limite de mensagens por segundo por socket, tamanho máximo de texto e de mídia. Reduzir `maxHttpBufferSize` quando a mídia sair do socket (item 8 da fase 2).
4. **Poda por temporizador.** Remover o `filter` a cada envio. Usar `setInterval` de 30 s e limitar a N mensagens por sala.
5. **Corrigir reconexão.** No cliente, reenviar `join-room` no evento `connect`. No servidor, rastrear o conjunto de sockets por usuário e só agendar a remoção quando o último socket sair (a grace period de 2 min).
6. **Persistência não bloqueante.** Trocar `writeFileSync` por escrita com debounce, ou persistir só salas fixas e verificadas.

## Fase 2: Escala (médio esforço)

7. **Broadcast leve.** `update-rooms` para a descoberta envia só id, nome e contagem de participantes. A lista completa de participantes vai só para quem está na sala.
8. **Mídia fora do socket.** Upload por `POST` HTTP com limite de tamanho, URL com TTL. O socket transporta só texto.
9. **DMs por sala de socket.** `socket.join('user:' + id)` e `io.to(...)`, em vez de varrer `io.sockets.sockets`.
10. **Índice de salas.** Guardar salas em `Map` por id.
11. **Autorização básica.** `delete-room` e `submit-verification` devem checar quem chama.

## Fase 3: Múltiplas instâncias (quando necessário)

12. `@socket.io/redis-adapter` com sticky sessions. Salas e mensagens em Redis com TTL, o que dispensa a varredura.

## Decisões

- Manter um processo com estado em memória até precisar de mais de uma instância.
- Porta: changelog diz `3101`, código usa `3001`. Alinhar a documentação.

## Inconsistências observadas

- `changelog.md` cita porta `3101`; `server.cjs` usa `3001`.
