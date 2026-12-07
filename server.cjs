const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  },
  maxHttpBufferSize: 1e7 // 10MB to support Base64 photos
});

const fs = require('fs');
const path = require('path');

const ROOMS_FILE = path.join(__dirname, 'rooms.json');

function loadRooms() {
  try {
    if (fs.existsSync(ROOMS_FILE)) {
      return JSON.parse(fs.readFileSync(ROOMS_FILE, 'utf8'));
    }
  } catch (err) {
    console.error('Error loading rooms:', err);
  }
  return [
    { id: 'fixed-1', name: 'Starbucks Central', type: 'fixed', distance: 150, isVerified: true, isOpen: true, participants: [], createdBy: 'Sistema' },
  ];
}

function saveRooms(roomsData) {
  try {
    // We don't save participants to the file, they are transient
    const roomsToSave = roomsData.map(r => ({ ...r, participants: [] }));
    fs.writeFileSync(ROOMS_FILE, JSON.stringify(roomsToSave, null, 2));
  } catch (err) {
    console.error('Error saving rooms:', err);
  }
}

let rooms = loadRooms();
let messages = {}; // roomId -> Message[]
const disconnectTimeouts = new Map(); // userId -> timeoutId

io.on('connection', (socket) => {
  console.log('User connected:', socket.id);

  socket.emit('update-rooms', rooms);

  socket.on('create-room', (newRoom) => {
    rooms.unshift({ ...newRoom, participants: [] });
    saveRooms(rooms);
    io.emit('update-rooms', rooms);
  });

  socket.on('delete-room', (roomId) => {
    console.log(`[SERVER] Deleting room: ${roomId}`);
    const index = rooms.findIndex(r => r.id === roomId);
    if (index !== -1) {
      rooms.splice(index, 1);
      delete messages[roomId];
      saveRooms(rooms);
      console.log(`[SERVER] Room ${roomId} deleted. Remaining: ${rooms.length}`);
      io.emit('update-rooms', [...rooms]); // Emit a new array reference
    }
  });

  socket.on('submit-verification', (roomId) => {
    const room = rooms.find(r => r.id === roomId);
    if (room) {
      room.isPending = true;
      saveRooms(rooms);
      io.emit('update-rooms', rooms);
    }
  });

  socket.on('join-room', ({ roomId, user }) => {
    // Cancela qualquer expiração pendente se o usuário voltou
    if (disconnectTimeouts.has(user.id)) {
      clearTimeout(disconnectTimeouts.get(user.id));
      disconnectTimeouts.delete(user.id);
      console.log('User returned, cancelling disconnect:', user.id);
    }

    socket.join(roomId);
    socket.userId = user.id; // Map userId to this socket
    
    const room = rooms.find(r => r.id === roomId);
    if (room) {
      if (!room.participants.find(p => p.id === user.id)) {
        room.participants.push(user);
        io.emit('update-rooms', rooms);
      }
      socket.emit('room-history', messages[roomId] || []);
    }
  });

  socket.on('send-message', ({ roomId, message }) => {
    if (!messages[roomId]) messages[roomId] = [];
    const fullMsg = { ...message, timestamp: Date.now() };
    messages[roomId].push(fullMsg);
    
    // Cleanup old messages (10 min)
    const tenMinAgo = Date.now() - 10 * 60 * 1000;
    messages[roomId] = messages[roomId].filter(m => m.timestamp > tenMinAgo);

    io.to(roomId).emit('new-message', fullMsg);
  });
  
  socket.on('send-direct-message', (message) => {
    const fullMsg = { ...message, timestamp: Date.now() };
    
    // Find recipient socket and send message
    let recipientFound = false;
    for (const [id, s] of io.sockets.sockets) {
      if (s.userId === message.recipientId) {
        s.emit('new-direct-message', fullMsg);
        recipientFound = true;
      }
    }
    
    // Send back to sender so they get the timestamp/real ID (if any)
    socket.emit('new-direct-message', fullMsg);
  });

  socket.on('leave-room', ({ roomId, userId }) => {
    socket.leave(roomId);
    const roomIndex = rooms.findIndex(r => r.id === roomId);
    if (roomIndex !== -1) {
      rooms[roomIndex].participants = rooms[roomIndex].participants.filter(p => p.id !== userId);
      
      if (rooms[roomIndex].type === 'adhoc' && rooms[roomIndex].participants.length === 0) {
        rooms.splice(roomIndex, 1);
        delete messages[roomId];
      }
      
      io.emit('update-rooms', rooms);
    }
  });

  socket.on('disconnect', () => {
    const userId = socket.userId;
    if (!userId) return;
    
    console.log('User socket disconnected (grace period started):', userId);
    
    // Inicia período de carência de 120 segundos (2 minutos)
    const timeout = setTimeout(() => {
      console.log('Grace period expired, removing user:', userId);
      
      // Remove user from all rooms
      let changed = false;
      rooms.forEach(room => {
        const initialLen = room.participants.length;
        room.participants = room.participants.filter(p => p.id !== userId);
        if (room.participants.length !== initialLen) changed = true;
      });

      // Cleanup empty adhoc rooms
      const initialCount = rooms.length;
      const roomsToKeep = rooms.filter(room => {
        if (room.type === 'adhoc' && room.participants.length === 0) {
          delete messages[room.id];
          return false;
        }
        return true;
      });
      
      if (changed || roomsToKeep.length !== initialCount) {
        rooms = roomsToKeep; // Final reassignment
        saveRooms(rooms);
        io.emit('update-rooms', [...rooms]);
      }
      
      disconnectTimeouts.delete(userId);
    }, 120000); // 120 segundos de tolerância (2 minutos)

    disconnectTimeouts.set(userId, timeout);
  });
});

const PORT = 3101;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Ephemeral Backend running on port ${PORT}`);
});
