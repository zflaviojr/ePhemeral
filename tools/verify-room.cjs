// Liberação manual de verificações (admin).
// Uso:
//   ADMIN_USER_ID=<id> node tools/verify-room.cjs list
//   ADMIN_USER_ID=<id> node tools/verify-room.cjs approve <roomId>
// URL do servidor: SERVER_URL (padrão http://localhost:3101).
// O ID precisa estar também na env ADMIN_USER_IDS do servidor.
const fs = require('fs');
const path = require('path');
const { io } = require('socket.io-client');

const [command, roomId] = process.argv.slice(2);
const adminId = process.env.ADMIN_USER_ID;
const url = process.env.SERVER_URL || 'http://localhost:3101';

if (!adminId || !['list', 'approve'].includes(command) || (command === 'approve' && !roomId)) {
  console.error('Uso: ADMIN_USER_ID=<id> node tools/verify-room.cjs list | approve <roomId>');
  process.exit(1);
}

const socket = io(url, { transports: ['websocket'] });
const done = (code) => { socket.close(); process.exit(code); };

socket.on('connect', () => {
  socket.emit('identify', { user: { id: adminId, name: 'Admin' } });
  if (command === 'list') socket.emit('list-verifications');
  else socket.emit('approve-verification', roomId);
});

socket.on('verification-list', (list) => {
  if (!list.length) console.log('Nenhum comprovante pendente.');
  list.forEach((item) => {
    const file = path.join(process.cwd(), `comprovante-${item.roomId}.${(item.receipt.match(/^data:image\/(\w+)/) || [])[1] || 'img'}`);
    fs.writeFileSync(file, Buffer.from(item.receipt.split(',')[1], 'base64'));
    console.log(`${item.roomId}  ${item.name}  (${item.createdBy})  enviado ${new Date(item.submittedAt).toISOString()}  -> ${file}`);
  });
  done(0);
});

socket.on('verification-approved', ({ roomId: id }) => { console.log(`Sala ${id} verificada.`); done(0); });
socket.on('server-error', (err) => { console.error('Recusado:', err); done(1); });
socket.on('connect_error', (err) => { console.error('Falha de conexão:', err.message); done(1); });
setTimeout(() => { console.error('Tempo esgotado.'); done(1); }, 10000);
