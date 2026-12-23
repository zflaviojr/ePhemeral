import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { io, Socket } from 'socket.io-client';
import { playDirectMessageBlip } from '../utils/notifySound';

// Interfaces
interface User {
  id: string;
  name: string;
  phone: string;
  email?: string;
  avatar?: string;
  banner?: string;
  welcomeMessage?: string;
  isOwner?: boolean;
  instagram?: string;
  showInstagram?: boolean;
  showWhatsapp?: boolean;
  // Posição do recorte da foto (0 a 1 em cada eixo, igual a background-position em %).
  avatarPos?: { x: number; y: number };
  bannerPos?: { x: number; y: number };
}

interface Message {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
  type: 'text' | 'media';
  mediaUrl?: string;
  senderAvatar?: string;
  senderAvatarPos?: { x: number; y: number };
  likes?: string[];
}

interface Room {
  id: string;
  name: string;
  type: 'fixed' | 'adhoc';
  distance: number;
  isOpen?: boolean;
  photo?: string;
  isVerified?: boolean;
  isPending?: boolean;
  verification?: { status: 'queued' | 'verified' | 'not_validated' | 'unvalidated' | 'rejected'; attempts?: number; reason?: string | null };
  radius?: number;
  durationKey?: DurationKey;
  charge?: { amountCents: number; paidCents?: number; promo?: boolean };
  expiresAt?: number;
  participants?: User[];
  participantCount?: number;
  createdBy?: string;
  createdById?: string;
  lat?: number;
  lng?: number;
  plan?: PlanKey;
  planLabel?: string;
  amount?: string;   // valor do Pix desta sala, em reais (ex.: "5.99")
  promo?: boolean;   // true se foi criada com preço promocional
}

export type PlanKey = '1h' | '12h' | '24h' | '30d' | '1y';

export interface PlanInfo {
  key: PlanKey;
  label: string;
  ms: number;
  price: string;        // normal, reais
  promoPrice: string;   // promocional, reais
  activePrice: string;  // o que se paga agora
}

export interface PlansInfo {
  promoActive: boolean;
  promoUntil: string;   // ISO 8601
  plans: PlanInfo[];
}

// Atividade: a sala remove quem ficar 10 min sem interação. O cliente avisa aos 9 min.
export const INACTIVITY_LIMIT_MS = 10 * 60 * 1000;
const ACTIVITY_PING_MS = 30 * 1000;

interface DirectMessage extends Message {
  recipientId: string;
}

interface RecentInteraction {
  user: User;
  timestamp: number;
}

interface EphemeralState {
  user: User | null;
  location: { lat: number; lng: number; accuracy?: number; approx?: boolean } | null;
  activeRoom: Room | null;
  activeDirectChat: User | null;
  messages: Message[];
  directMessages: Record<string, DirectMessage[]>;
  unreadDirectMessages: Record<string, boolean>;
  contacts: User[];
  recentInteractions: RecentInteraction[];
  rooms: Room[];
  socket: Socket | null;
  verifyingRoomId: string | null;
  notice: string | null;
  leavePromptOpen: boolean;
  lastRoomActivityAt: number;


  // Actions
  setNotice: (notice: string | null) => void;
  setLeavePromptOpen: (open: boolean) => void;
  touchRoomActivity: () => void;
  initSocket: () => void;
  setUser: (user: User | null) => void;
  updateUser: (data: Partial<User>) => void;
  setLocation: (location: { lat: number; lng: number; accuracy?: number; approx?: boolean }) => void;
  setActiveRoom: (room: Room | null) => void;
  setActiveDirectChat: (user: User | null) => void;
  addRoom: (room: Partial<Room> & { id: string; name: string; type: 'fixed' | 'adhoc' }) => void;
  addMessage: (msg: Omit<Message, 'timestamp'>) => void;
  addDirectMessage: (msg: Omit<DirectMessage, 'timestamp'>) => void;
  toggleMessageLike: (messageId: string) => void;
  toggleDirectLike: (messageId: string, otherUserId: string) => void;
  pruneMessages: () => void;
  setRooms: (rooms: Room[]) => void;
  addContact: (user: User) => void;
  removeContact: (userId: string) => void;
  addRecentInteraction: (user: User) => void;
  pruneRecentInteractions: () => void;
  joinRoom: (roomId: string, user: User) => void;
  leaveRoom: (roomId: string, userId: string) => void;
  // paymentProof e paidAmount são null quando o Pix já foi confirmado pelo provedor (sem comprovante).
  submitVerification: (roomId: string, paymentProof: string | null, idDoc: string | null, paidAmount: string | null) => Promise<VerificationResult>;
  getPixPayment: (roomId: string, email?: string) => Promise<PixPayment>;
  getPixStatus: (roomId: string) => Promise<PixStatus>;
  setRoomDuration: (roomId: string, durationKey: DurationKey) => Promise<{ ok: boolean; error?: string }>;
  getPricing: () => Promise<PricingInfo>;
  deleteRoom: (roomId: string) => void;
  setVerifyingRoomId: (roomId: string | null) => void;
  markActivity: () => void;
}

export type DurationKey = '1h' | '12h' | '24h' | '30d' | '1y';

export type PixPayment =
  | { ok: true; key: string; amount: string; amountCents: number; promo: boolean; durationKey: DurationKey; durationLabel: string; merchantName: string; brCode: string; status: 'pending' | 'paid'; paidAt: number | null }
  | { ok: false; error: string };

export type PixStatus = { ok: true; status: 'pending' | 'paid'; paidAt: number | null } | { ok: false; error: string };

export interface PricingTier {
  key: DurationKey;
  label: string;
  priceCents: number;
  promoCents: number;
}

export type PricingInfo =
  | { ok: true; promoActive: boolean; promoUntil: string; tiers: PricingTier[] }
  | { ok: false; error: string };

export type VerificationResult = { ok: true; status: string } | { ok: false; error: string; expectedCents?: number; paidCents?: number };

export const DURATION_OPTIONS: Array<{ key: DurationKey; label: string }> = [
  { key: '1h', label: '1 h' },
  { key: '12h', label: '12 h' },
  { key: '24h', label: '24 h' },
  { key: '30d', label: '30 dias' },
  { key: '1y', label: '1 ano' },
];

const SERVER_URL = window.location.origin;
let lastActivitySentAt = 0;

const SERVER_ERROR_TEXT: Record<string, string> = {
  amount_mismatch: 'O valor informado não confere com o valor da sala. Confira o comprovante.',
  invalid_plan: 'Escolha um tempo de vida para a sala.',
  payment_proof_required: 'Anexe o comprovante de pagamento.',
  rate_limited: 'Muitas ações seguidas. Aguarde um instante.',
  limit_ephemeral: 'Você já tem 2 salas efêmeras. Apague uma ou aguarde ela expirar para criar outra.',
  limit_fixed_short: 'Você já tem 10 salas fixas de duração menor que 1 ano. Apague uma para criar outra.',
  limit_fixed_yearly: 'Você já atingiu o limite de 1000 salas fixas de 1 ano.',
};

export const useEphemeralStore = create<EphemeralState>()(
  persist(
    (set, get) => ({
      user: null,
      location: null,
      activeRoom: null,
      activeDirectChat: null,
      messages: [],
      directMessages: {},
      unreadDirectMessages: {},
      contacts: [],
      recentInteractions: [],
      rooms: [],
      socket: null,
      verifyingRoomId: null,
      notice: null,
      leavePromptOpen: false,
      lastRoomActivityAt: Date.now(),

      setNotice: (notice) => set({ notice }),
      setLeavePromptOpen: (open) => set({ leavePromptOpen: open }),

      // Qualquer toque/rolagem na área do app conta como atividade. Avisa o servidor no máximo a cada 30 s.
      touchRoomActivity: () => {
        const now = Date.now();
        const { socket, activeRoom, lastRoomActivityAt } = get();
        set({ lastRoomActivityAt: now });
        if (socket && activeRoom && now - lastRoomActivityAt > ACTIVITY_PING_MS) {
          socket.emit('room-activity', { roomId: activeRoom.id });
        }
      },

      initSocket: () => {
        if (get().socket) return;
        const socket = io(SERVER_URL);

        // Reconexão: o servidor não guarda mais o vínculo do socket antigo,
        // então reanuncia a identidade e volta para a sala ativa.
        socket.on('connect', () => {
          const { user, activeRoom } = get();
          if (!user) return;
          socket.emit('identify', { user });
          if (activeRoom) socket.emit('join-room', { roomId: activeRoom.id, user });
        });

        socket.on('server-error', (err) => {
          console.warn('[socket] evento recusado pelo servidor:', err);
          const text = SERVER_ERROR_TEXT[err?.code as string];
          if (text) set({ notice: text });
        });

        // Ficou inativo por mais de 10 minutos: saiu da sala automaticamente.
        socket.on('removed-for-inactivity', ({ roomId }) => {
          const current = get().activeRoom;
          if (current?.id !== roomId) return;
          set({
            activeRoom: null,
            messages: [],
            leavePromptOpen: false,
            notice: 'Você saiu da sala por inatividade (10 minutos sem interação).',
          });
        });

        socket.on('room-participants', ({ roomId, participants }) => {
          const current = get().activeRoom;
          if (current && current.id === roomId) set({ activeRoom: { ...current, participants } });
        });

        // Saída forçada (ex.: inatividade de 10 min): sai da sala e avisa na descoberta.
        socket.on('removed-from-room', ({ roomId, reason }) => {
          const current = get().activeRoom;
          if (current?.id !== roomId) return;
          set({
            activeRoom: null,
            messages: [],
            notice: reason === 'inactive' ? 'Você saiu da sala por inatividade (10 min sem atividade).' : null,
          });
        });

        socket.on('room-closed', ({ roomId }) => {
          const current = get().activeRoom;
          set(state => ({ rooms: state.rooms.filter(r => r.id !== roomId) }));
          if (current?.id === roomId) set({ activeRoom: null, messages: [] });
        });
        
        socket.on('update-rooms', (rooms) => {
          set({ rooms });
          const currentActive = get().activeRoom;
          if (currentActive) {
            const updated = rooms.find((r: Room) => r.id === currentActive.id);
            if (updated) {
              // A lista de descoberta não traz participantes: preserva os recebidos por 'room-participants'.
              set({ activeRoom: { ...updated, participants: currentActive.participants } });
            } else if (currentActive.type === 'adhoc') {
              // Ad-hoc room was closed/deleted, return to discovery
              set({ activeRoom: null });
            }
          }
        });
        socket.on('new-message', (msg) => {
          set(state => {
            // O socket pode continuar na sala anterior (ex.: voltou pelo botão inferior).
            // Mensagens de outra sala não entram na sala ativa.
            if (msg.roomId && state.activeRoom?.id !== msg.roomId) return state;

            // Se a mensagem já existe (optimistic update), não duplica
            if (state.messages.find(m => m.id === msg.id)) return state;
            
            // Caso seja a nossa própria mensagem que voltou do servidor com o ID real, 
            // opcionalmente poderíamos substituir a temporária. 
            // Por simplicidade, vamos apenas garantir que a lista seja limpa de duplicatas.
            const filtered = state.messages.filter(m => !(m.senderId === msg.senderId && m.text === msg.text && m.timestamp > Date.now() - 2000 && m.id.startsWith('temp-')));
            
            return { messages: [...filtered, msg] };
          });
        });
        socket.on('new-direct-message', (msg) => {
          // Toca o blip só para DM recebida de outra pessoa e que ainda não estava na lista.
          const current = get();
          const chatIdForSound = msg.senderId === current.user?.id ? msg.recipientId : msg.senderId;
          const alreadyHad = (current.directMessages[chatIdForSound] || []).some(m => m.id === msg.id);
          if (msg.senderId !== current.user?.id && !alreadyHad) playDirectMessageBlip();

          set(state => {
            const chatId = msg.senderId === state.user?.id ? msg.recipientId : msg.senderId;
            const currentMsgs = state.directMessages[chatId] || [];
            
            // Avoid duplicates
            if (currentMsgs.find(m => m.id === msg.id)) return state;
            
            const nextUnread = { ...state.unreadDirectMessages };
            if (state.activeDirectChat?.id !== chatId && msg.senderId !== state.user?.id) {
              nextUnread[chatId] = true;
              
              // NEW: Show notification in the room for the recipient
              if (state.activeRoom) {
                setTimeout(() => {
                  set(s => ({
                    messages: [...s.messages, {
                      id: 'notif-' + Date.now(),
                      senderId: 'system',
                      senderName: 'Sistema',
                      text: `Você recebeu uma nova mensagem privada de ${msg.senderName}!`,
                      type: 'text',
                      timestamp: Date.now()
                    }]
                  }));
                }, 100);
              }
            }

            return {
              unreadDirectMessages: nextUnread,
              directMessages: {
                ...state.directMessages,
                [chatId]: [...currentMsgs, msg]
              }
            };
          });
        });
        socket.on('room-history', (history) => set({ messages: history }));
        socket.on('message-liked', ({ roomId, messageId, likes }) => {
          set(state => {
            if (state.activeRoom?.id !== roomId) return state;
            return { messages: state.messages.map(m => (m.id === messageId ? { ...m, likes } : m)) };
          });
        });
        socket.on('direct-message-liked', ({ messageId, userId, liked }) => {
          set(state => {
            const next: Record<string, DirectMessage[]> = {};
            for (const [chatId, list] of Object.entries(state.directMessages)) {
              next[chatId] = list.map(m => {
                if (m.id !== messageId) return m;
                const current = (m.likes || []).filter(id => id !== userId);
                return { ...m, likes: liked ? [...current, userId] : current };
              });
            }
            return { directMessages: next };
          });
        });

        set({ socket });
      },

      setUser: (user) => {
        set({ user });
        const socket = get().socket;
        if (socket?.connected && user) socket.emit('identify', { user });
      },
      setLocation: (location) => set({ location }),
      
      setActiveRoom: (room) => {
        const { socket, user, activeRoom: previous } = get();
        set({ lastRoomActivityAt: Date.now() });

        // Mesma sala (ex.: saiu pelo botão inferior e voltou clicando na sala):
        // o socket continua dentro dela, então mantém o histórico e não reentra.
        if (room && previous && previous.id === room.id) {
          set({ activeRoom: { ...previous, ...room, participants: previous.participants } });
          return;
        }

        // Trocar de sala não é sair dela: a sala anterior continua existindo
        // (o usuário só voltou para a tela principal). Mensagens dela são filtradas no cliente.
        if (socket && room && user) {
          socket.emit('join-room', { roomId: room.id, user });
        }
        set({ activeRoom: room, messages: [] });
      },

      setActiveDirectChat: (targetUser) => {
        if (targetUser) {
          get().addRecentInteraction(targetUser);
          set(state => {
            const next = { ...state.unreadDirectMessages };
            delete next[targetUser.id];
            return { unreadDirectMessages: next };
          });
        }
        set({ activeDirectChat: targetUser });
      },
      
      addMessage: (msg) => {
        const { socket, activeRoom } = get();
        if (socket && activeRoom) {
          socket.emit('send-message', { roomId: activeRoom.id, message: msg });
        }
      },

      addDirectMessage: (msg) => {
        const { socket, user } = get();
        const fullMsg = { ...msg, timestamp: Date.now() } as DirectMessage;
        
        // Optimistic update
        set(state => {
          const chatId = fullMsg.recipientId === user?.id ? fullMsg.senderId : fullMsg.recipientId;
          const currentMsgs = state.directMessages[chatId] || [];
          return {
            directMessages: {
              ...state.directMessages,
              [chatId]: [...currentMsgs, fullMsg]
            }
          };
        });

        if (socket) {
          socket.emit('send-direct-message', fullMsg);
        }
      },

      toggleMessageLike: (messageId) => {
        const { socket, activeRoom } = get();
        if (socket && activeRoom) {
          socket.emit('toggle-message-like', { roomId: activeRoom.id, messageId });
        }
      },

      toggleDirectLike: (messageId, otherUserId) => {
        const { socket, user, directMessages } = get();
        if (!user) return;
        const msg = (directMessages[otherUserId] || []).find(m => m.id === messageId);
        const liked = !(msg?.likes || []).includes(user.id);
        if (socket) {
          socket.emit('toggle-direct-like', { messageId, otherUserId, liked });
        }
      },

      pruneMessages: () => {
        const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
        set((state) => {
          // Retorna o mesmo estado quando nada expirou: evita re-render a cada 5 s.
          let dmChanged = false;
          const newDirectMessages: Record<string, DirectMessage[]> = {};
          for (const [key, list] of Object.entries(state.directMessages)) {
            const kept = list.filter(m => m.timestamp > tenMinutesAgo);
            if (kept.length !== list.length || kept.length === 0) dmChanged = true;
            if (kept.length > 0) newDirectMessages[key] = kept;
          }

          const keptMessages = state.messages.filter((m) => m.timestamp > tenMinutesAgo);
          const msgsChanged = keptMessages.length !== state.messages.length;

          if (!dmChanged && !msgsChanged) return state;
          return {
            messages: msgsChanged ? keptMessages : state.messages,
            directMessages: dmChanged ? newDirectMessages : state.directMessages
          };
        });
      },

      setRooms: (rooms) => set({ rooms }),
      
      addRoom: (room) => {
        const { socket } = get();
        if (socket) {
          socket.emit('create-room', room);
        }
      },

      updateUser: (data) => {
        set((state) => ({
          user: state.user ? { ...state.user, ...data } : null
        }));
        const { socket, user } = get();
        if (socket?.connected && user) socket.emit('identify', { user });
      },
      
      addContact: (user) => set((state) => {
        if (state.contacts.find(c => c.id === user.id)) return state;
        return { contacts: [...state.contacts, user] };
      }),

      removeContact: (userId) => set((state) => ({
        contacts: state.contacts.filter(c => c.id !== userId)
      })),

      addRecentInteraction: (user) => set((state) => {
        const filtered = state.recentInteractions.filter(ri => ri.user.id !== user.id);
        return {
          recentInteractions: [{ user, timestamp: Date.now() }, ...filtered]
        };
      }),

      pruneRecentInteractions: () => {
        const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
        set((state) => {
          const kept = state.recentInteractions.filter(ri => ri.timestamp > tenMinutesAgo);
          return kept.length === state.recentInteractions.length ? state : { recentInteractions: kept };
        });
      },

      joinRoom: (roomId, user) => {
        const { socket } = get();
        if (socket) socket.emit('join-room', { roomId, user });
      },

      leaveRoom: (roomId: string, userId: string) => {
        const { socket } = get();
        if (socket) socket.emit('leave-room', { roomId, userId });
      },

      submitVerification: (roomId, paymentProof, idDoc, paidAmount) => new Promise<VerificationResult>((resolve) => {
        const { socket } = get();
        if (!socket) return resolve({ ok: false, error: 'offline' });
        socket.timeout(15000).emit('submit-verification', { roomId, paymentProof, idDoc, paidAmount }, (err: Error | null, res: VerificationResult) => {
          resolve(err ? { ok: false, error: 'timeout' } : res);
        });
      }),

      getPricing: () => new Promise<PricingInfo>((resolve) => {
        const { socket } = get();
        if (!socket) return resolve({ ok: false, error: 'offline' });
        socket.timeout(8000).emit('get-pricing', {}, (err: Error | null, res: PricingInfo) => {
          resolve(err ? { ok: false, error: 'timeout' } : res);
        });
      }),

      // Atividade do usuário: avisa o servidor para não remover por inatividade (no máximo 1 vez por minuto).
      markActivity: () => {
        const now = Date.now();
        if (now - lastActivitySentAt < 60_000) return;
        const { socket, activeRoom } = get();
        if (!socket?.connected || !activeRoom) return;
        lastActivitySentAt = now;
        socket.emit('activity');
      },

      // Pede ao servidor o código Pix (QR code / copia e cola) da verificação desta sala.
      getPixPayment: (roomId: string, email?: string) => new Promise<PixPayment>((resolve) => {
        const { socket } = get();
        if (!socket) return resolve({ ok: false, error: 'offline' });
        socket.timeout(8000).emit('get-pix-payment', { roomId, email }, (err: Error | null, res: PixPayment) => {
          resolve(err ? { ok: false, error: 'timeout' } : res);
        });
      }),

      // Polling do status do Pix (o servidor consulta o provedor de pagamento).
      getPixStatus: (roomId: string) => new Promise<PixStatus>((resolve) => {
        const { socket } = get();
        if (!socket) return resolve({ ok: false, error: 'offline' });
        socket.timeout(8000).emit('get-pix-status', { roomId }, (err: Error | null, res: PixStatus) => {
          resolve(err ? { ok: false, error: 'timeout' } : res);
        });
      }),

      // Tempo de vida escolhido na tela de preços (antes do Pix). Trocar o tempo zera a cobrança anterior.
      setRoomDuration: (roomId: string, durationKey: DurationKey) => new Promise<{ ok: boolean; error?: string }>((resolve) => {
        const { socket } = get();
        if (!socket) return resolve({ ok: false, error: 'offline' });
        socket.timeout(8000).emit('set-room-duration', { roomId, durationKey }, (err: Error | null, res: { ok: boolean; error?: string }) => {
          resolve(err ? { ok: false, error: 'timeout' } : res);
        });
      }),

      deleteRoom: (roomId) => {
        const { socket } = get();
        if (socket) socket.emit('delete-room', roomId);
        set(state => ({
          rooms: state.rooms.filter(r => r.id !== roomId)
        }));
      },

      setVerifyingRoomId: (roomId) => set({ verifyingRoomId: roomId })
    }),
    {
      name: 'ephemeral-storage',
      storage: createJSONStorage(() => localStorage),
      // Only persist user profile and contacts list. 
      // Messages and recent interactions are ephemeral and handled by the server or transient state.
      partialize: (state) => ({
        user: state.user,
        contacts: state.contacts
      })
    }
  )
);

export const getUserColor = (id?: string) => {
  if (!id) return '#ccc';
  const colors = ['#8A88FB', '#FF7E67', '#FFD166', '#06D6A0', '#118AB2', '#EF476F'];
  const charSum = id.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return colors[charSum % colors.length];
};
