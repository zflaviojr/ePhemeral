import { useState, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useEphemeralStore } from '../../hooks/useEphemeralStore';
import { ArrowLeft, Send, Image as ImageIcon, Users, Info, X, LogOut } from 'lucide-react';
import { Button, Card } from '../base/Base';
import { SideTab } from '../base/SideTab';
import { ProfilePreview } from './ProfilePreview';
import { DirectChat } from './DirectChat';
import { LikeButton } from './LikeButton';
import { OwnMessageActions } from './OwnMessageActions';
import { isWithinRoomRange } from '../../utils/geo';

interface ChatRoomProps {
  onViewChange: (view: 'discovery') => void;
}

// Mensagens de sistema da sala ("entrou na sala", "saiu da sala" e aviso de mensagem privada) duram o mesmo
// que as mensagens dos usuários: 10 min, igual ao prazo de gravação no servidor (MESSAGE_TTL_MS).
const SYSTEM_MSG_VISIBLE_MS = 10 * 60 * 1000;

const SYSTEM_MSG_FADE_MS = 800;

// Mensagem de sistema: esmaece e recolhe nos últimos 0,8 s, depois sai da lista.
const SystemMessage: React.FC<{ text: string; timestamp: number; visibleMs?: number }> = ({ text, timestamp, visibleMs = SYSTEM_MSG_VISIBLE_MS }) => {
  const [phase, setPhase] = useState<'in' | 'out' | 'gone'>(() => {
    const age = Date.now() - timestamp;
    if (age >= visibleMs) return 'gone';
    return age >= visibleMs - SYSTEM_MSG_FADE_MS ? 'out' : 'in';
  });
  useEffect(() => {
    const age = Date.now() - timestamp;
    if (age >= visibleMs) return; // já passou do prazo: o estado inicial já está em 'gone'
    const timers: number[] = [];
    if (age < visibleMs - SYSTEM_MSG_FADE_MS) {
      timers.push(window.setTimeout(() => setPhase('out'), visibleMs - SYSTEM_MSG_FADE_MS - age));
    }
    timers.push(window.setTimeout(() => setPhase('gone'), visibleMs - age));
    return () => timers.forEach(t => window.clearTimeout(t));
  }, [timestamp, visibleMs]);
  if (phase === 'gone') return null;
  return (
    <div className={`system-msg-center ${phase === 'out' ? 'leaving' : ''}`}>
      <span>{text}</span>
    </div>
  );
};

export const ChatRoom: React.FC<ChatRoomProps> = ({ onViewChange }) => {
  const { t } = useTranslation();
  // Assina só os campos usados aqui: sem isso, a sala (montada mesmo oculta)
  // re-renderiza a cada atualização de descoberta, contatos ou limpeza de mensagens.
  const { activeRoom, messages, addMessage, user, setActiveRoom, leaveRoom, toggleMessageLike, editMessage, deleteMessage, activeDirectChat, setActiveDirectChat, leavePromptOpen, setLeavePromptOpen } = useEphemeralStore(useShallow(s => ({
    activeRoom: s.activeRoom,
    messages: s.messages,
    addMessage: s.addMessage,
    user: s.user,
    setActiveRoom: s.setActiveRoom,
    leaveRoom: s.leaveRoom,
    toggleMessageLike: s.toggleMessageLike,
    editMessage: s.editMessage,
    deleteMessage: s.deleteMessage,
    activeDirectChat: s.activeDirectChat,
    setActiveDirectChat: s.setActiveDirectChat,
    leavePromptOpen: s.leavePromptOpen,
    setLeavePromptOpen: s.setLeavePromptOpen,
  })));
  const [inputText, setInputText] = useState('');
  const [editingMsg, setEditingMsg] = useState<{ id: string; text: string } | null>(null);
  const [replyingTo, setReplyingTo] = useState<{ id: string; senderName: string; text: string; type: 'text' | 'media' } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [showMembers, setShowMembers] = useState(true);
  const showLeaveConfirm = leavePromptOpen;
  const setShowLeaveConfirm = setLeavePromptOpen;
  const [activeSenders, setActiveSenders] = useState<Record<string, boolean>>({});
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [viewerImage, setViewerImage] = useState<string | null>(null);
  const [isAutoScrollEnabled, setIsAutoScrollEnabled] = useState(true);
  
  // Exit animation state
  const [localParticipants, setLocalParticipants] = useState<any[]>([]);
  const [exitingIds, setExitingIds] = useState<Set<string>>(new Set());
  const [previewUser, setPreviewUser] = useState<any | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const roomIdRef = useRef<string | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A entrada na sala é feita por setActiveRoom (store). Não reentrar aqui:
  // cada join extra fazia o servidor reenviar todo o histórico.

  useEffect(() => {
    if (!activeRoom) return;
    const storeParts = activeRoom.participants || [];

    // Sala trocada: não há "saída" a animar. Mostra só os participantes da sala nova
    // e descarta qualquer animação ou timer da sala anterior.
    if (roomIdRef.current !== activeRoom.id) {
      roomIdRef.current = activeRoom.id;
      if (exitTimerRef.current) clearTimeout(exitTimerRef.current);
      setExitingIds(new Set());
      setLocalParticipants(storeParts);
      return;
    }

    const currentIds = new Set(storeParts.map(p => p.id));
    const leftParticipants = localParticipants.filter(p => !currentIds.has(p.id) && !exitingIds.has(p.id));

    if (leftParticipants.length > 0) {
      setExitingIds(prev => {
        const next = new Set(prev);
        leftParticipants.forEach(p => next.add(p.id));
        return next;
      });
      exitTimerRef.current = setTimeout(() => {
        setExitingIds(prev => {
          const next = new Set(prev);
          leftParticipants.forEach(p => next.delete(p.id));
          return next;
        });
        setLocalParticipants(storeParts);
      }, 1000);
    } else {
      setLocalParticipants(storeParts);
    }
  }, [activeRoom?.id, activeRoom?.participants]);

  useEffect(() => {
    if (isAutoScrollEnabled && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, isAutoScrollEnabled]);

  const handleScroll = () => {
    if (scrollRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = scrollRef.current;
      setIsAutoScrollEnabled(scrollHeight - scrollTop - clientHeight < 60);
    }
  };

  useEffect(() => {
    const latestMsg = messages[messages.length - 1];
    if (latestMsg && latestMsg.senderId !== 'system') {
      setActiveSenders(prev => ({ ...prev, [latestMsg.senderId]: true }));
      const timer = setTimeout(() => {
        setActiveSenders(prev => ({ ...prev, [latestMsg.senderId]: false }));
      }, 2000);
      return () => clearTimeout(timer);
    }
  }, [messages]);

  const handleSend = () => {
    if (editingMsg) {
      const clean = inputText.trim();
      if (clean && clean !== editingMsg.text) {
        editMessage(editingMsg.id, clean);
      }
      setEditingMsg(null);
      setInputText('');
      return;
    }
    if ((inputText.trim() || pendingImage) && user) {
      const tempId = 'temp-' + Math.random().toString(36).substr(2, 9);
      const newMsg = {
        id: tempId,
        senderId: user.id,
        senderName: user.name,
        senderAvatar: user.avatar,
        senderAvatarPos: user.avatarPos,
        text: inputText,
        type: (pendingImage ? 'media' : 'text') as 'media' | 'text',
        mediaUrl: pendingImage || undefined,
        timestamp: Date.now(),
        replyTo: replyingTo || undefined
      };

      // Optimistic Update: Mostra na tela imediatamente
      useEphemeralStore.setState(state => ({ messages: [...state.messages, newMsg] }));

      // Envia para o servidor
      addMessage(newMsg);
      
      setInputText('');
      setPendingImage(null);
      setReplyingTo(null);
      setIsAutoScrollEnabled(true);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => setPendingImage(reader.result as string);
      reader.readAsDataURL(file);
    }
  };

  // Saída definitiva da sala (aba "Sair"). A seta do topo só volta para a descoberta.
  const confirmLeave = () => {
    if (user && activeRoom) {
      // A mensagem "saiu da sala" é gerada pelo servidor (senderId "system").
      leaveRoom(activeRoom.id, user.id);
    }
    setLeavePromptOpen(false);
    setActiveRoom(null);
    onViewChange('discovery');
  };

  // Verificação de alcance: ao sair do raio da sala, a pessoa sai dela sozinha.
  // Roda a cada nova leitura de localização e também a cada 15 s.
  useEffect(() => {
    if (!activeRoom || !user) return;
    const roomId = activeRoom.id;
    const userId = user.id;
    const checkRange = () => {
      const state = useEphemeralStore.getState();
      const loc = state.location;
      const room = state.activeRoom;
      if (!loc || loc.approx || !room || room.id !== roomId) return;
      if (room.lat == null || room.lng == null) return; // sala sem coordenadas: nada a verificar
      const radius = room.radius || (room.type === 'fixed' ? 50 : 100);
      if (isWithinRoomRange(loc, room.lat, room.lng, radius)) return;
      state.setNotice('Você saiu da sala por estar fora do alcance dela.');
      state.leaveRoom(roomId, userId);
      state.setActiveRoom(null);
      onViewChange('discovery');
    };
    checkRange();
    const unsubscribe = useEphemeralStore.subscribe((s, prev) => {
      if (s.location !== prev.location) checkRange();
    });
    const intervalId = window.setInterval(checkRange, 15000);
    return () => {
      unsubscribe();
      window.clearInterval(intervalId);
    };
  }, [activeRoom?.id, user?.id, onViewChange]);

  // Mobile Keyboard fix: Force scroll to top on blur without affecting layout
  const handleBlur = () => {
    setTimeout(() => {
      window.scrollTo(0, 0);
    }, 100);
  };

  if (activeDirectChat) {
    return <DirectChat onBack={() => setActiveDirectChat(null)} />;
  }

  if (!activeRoom) return null;

  const displayParticipants = [
    ...localParticipants,
    ...localParticipants.filter(p => exitingIds.has(p.id))
  ].filter((v, i, a) => a.findIndex(t => t.id === v.id) === i);

  return (
    <div className="chat-container ph-theme">
      <header className="chat-header glass-panel rounded-header shadow-glow">
        {/* Voltar só vai para a descoberta: a pessoa continua na sala. Sair é pelo botão de baixo. */}
        <button className="ph-back-btn" onClick={() => onViewChange('discovery')} aria-label="Voltar para a descoberta" title="Voltar para a descoberta">
          <ArrowLeft size={22} />
        </button>
        <div className="room-info-header">
          <h2>{activeRoom.name}</h2>
          <div className="room-meta">
            <span className="room-type-tag">{activeRoom.type === 'fixed' ? 'Premium' : 'Efêmera'}</span>
            <span className="creator-header-tag">by {activeRoom.createdBy || 'Sistema'} · {displayParticipants.length} {displayParticipants.length === 1 ? 'pessoa' : 'pessoas'}</span>
          </div>
        </div>
        <button className="header-btn" onClick={() => setShowMembers(!showMembers)}>
          <Users size={22} />
        </button>
      </header>

      <div className="chat-body-v-layout">
        <div className="chat-middle-section">
          <aside className={`members-sidebar participants-strip glass-panel ${showMembers ? 'open' : 'closed'}`}>
            <div className="sidebar-scroll">
              {displayParticipants.map(p => (
                <div className="member-wrap" key={p.id}>
                <div
                  key={p.id}
                  className={`member-avatar ${activeSenders[p.id] ? 'speaking-glow' : ''} ${exitingIds.has(p.id) ? 'member-exit' : ''}`}
                  style={{ 
                    backgroundImage: p.avatar ? `url(${p.avatar})` : 'none',
                    backgroundColor: p.avatar ? 'transparent' : 'white',
                    backgroundSize: 'cover',
                    backgroundPosition: `${(p.avatarPos?.x ?? 0.5) * 100}% ${(p.avatarPos?.y ?? 0.5) * 100}%`,
                    backgroundRepeat: 'no-repeat',
                    cursor: 'pointer'
                  } as any}
                  title={p.name}
                  onClick={() => p.id !== user?.id && setPreviewUser(p)}
                >
                  {!p.avatar && p.name[0]}
                </div>
                <span className="member-name">{p.name.split(' ')[0]}</span>
                </div>
              ))}
            </div>
          </aside>

          <div className="chat-messages-area" ref={scrollRef} onScroll={handleScroll}>
            <div className="ephemeral-alert-pill">
              <span className="info-icon-wrapper"><Info size={12} /></span>
              <span>{t('chat.ephemeral_note')}</span>
            </div>
            {messages.map((msg) => {
              if (msg.senderId === 'system') {
                return <SystemMessage key={msg.id} text={msg.text} timestamp={msg.timestamp} />;
              }

              const age = Date.now() - msg.timestamp;
              const isDissolving = age > (10 * 60 * 1000) - 8000;
              const isOwn = msg.senderId === user?.id;
              
              return (
                <div key={msg.id} className={`msg-row ${isOwn ? 'row-own' : ''}`}>
                  {(
                    <div 
                      className="msg-avatar-pill"
                      role="button"
                      title={msg.senderName}
                      onClick={() => setPreviewUser(
                        activeRoom?.participants?.find((p: any) => p.id === msg.senderId) ?? { id: msg.senderId, name: msg.senderName, avatar: msg.senderAvatar }
                      )}
                      style={{ cursor: 'pointer', 
                        backgroundImage: msg.senderAvatar ? `url(${msg.senderAvatar})` : 'none',
                        backgroundColor: msg.senderAvatar ? 'transparent' : 'white',
                        backgroundSize: 'cover',
                        backgroundPosition: `${(msg.senderAvatarPos?.x ?? 0.5) * 100}% ${(msg.senderAvatarPos?.y ?? 0.5) * 100}%`,
                        backgroundRepeat: 'no-repeat'
                      } as any}
                    >
                      {!msg.senderAvatar && msg.senderName[0]}
                    </div>
                  )}
                  <div className={`msg-wrapper ${isOwn ? 'msg-own' : ''} ${isDissolving ? 'msg-dissolve' : ''}`}>
                    {!isOwn && <div className="msg-sender" style={{ cursor: 'pointer' }} onClick={() => setPreviewUser(activeRoom?.participants?.find((p: any) => p.id === msg.senderId) ?? { id: msg.senderId, name: msg.senderName, avatar: msg.senderAvatar })}>{msg.senderName}</div>}
                    <OwnMessageActions
                      enabled={isOwn}
                      timestamp={msg.timestamp}
                      canEdit={msg.type === 'text'}
                      onReply={() => {
                        setEditingMsg(null);
                        setReplyingTo({
                          id: msg.id,
                          senderName: msg.senderName,
                          text: msg.type === 'media' && !msg.text ? '📷 Foto' : msg.text,
                          type: msg.type,
                        });
                        inputRef.current?.focus();
                      }}
                      onEdit={() => {
                        setReplyingTo(null);
                        setEditingMsg({ id: msg.id, text: msg.text });
                        setInputText(msg.text);
                        setPendingImage(null);
                        inputRef.current?.focus();
                      }}
                      onDelete={() => deleteMessage(msg.id)}
                    >
                    <div className="msg-bubble shadow-sm">
                      {msg.replyTo && (
                        <div className="msg-reply-quote">
                          <div className="msg-reply-quote-sender">{msg.replyTo.senderName}</div>
                          <div className="msg-reply-quote-text">{msg.replyTo.text}</div>
                        </div>
                      )}
                      {msg.type === 'media' && msg.mediaUrl && (
                        <div className="msg-media">
                          <img src={msg.mediaUrl} alt="Content" onClick={() => setViewerImage(msg.mediaUrl!)} style={{ cursor: 'zoom-in' }} />
                        </div>
                      )}
                      {msg.text && <div className="msg-text">{msg.text}</div>}
                      <div className="msg-time">
                        {msg.editedAt && <span className="msg-edited">editada · </span>}
                        {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </div>
                    </OwnMessageActions>
                    <div className="msg-like-row">
                      <LikeButton
                        liked={!!user && !!msg.likes?.includes(user.id)}
                        count={msg.likes?.length ?? 0}
                        onToggle={() => toggleMessageLike(msg.id)}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {viewerImage && (
        <div className="image-viewer-overlay" onClick={() => setViewerImage(null)}>
          <img className="image-viewer-img" src={viewerImage} alt="Imagem ampliada" onClick={(e) => e.stopPropagation()} />
          <button className="image-viewer-close" onClick={() => setViewerImage(null)} aria-label="Fechar"><X size={22} /></button>
        </div>
      )}
      {pendingImage && (
          <div className="image-preview-stage-full glass-panel shadow-glow">
            <div className="preview-container">
              <img src={pendingImage} alt="Pending" />
              <button className="remove-preview-btn" onClick={() => setPendingImage(null)}>
                <X size={18} />
              </button>
            </div>
          </div>
        )}

        {replyingTo && (
          <div className="reply-preview-bar glass-panel">
            <div className="reply-preview-content">
              <span className="reply-preview-sender">{replyingTo.senderName}</span>
              <span className="reply-preview-text">{replyingTo.text}</span>
            </div>
            <button
              type="button"
              className="reply-preview-close"
              onClick={() => setReplyingTo(null)}
              aria-label="Cancelar resposta"
            >
              <X size={16} />
            </button>
          </div>
        )}

        <footer className="chat-footer-full glass-panel">
          <input type="file" id="chat-file" hidden accept="image/*" onChange={handleFileChange} />
          <button className="footer-action" onClick={() => document.getElementById('chat-file')?.click()}>
            <ImageIcon size={24} />
          </button>
          <input 
            ref={inputRef}
            type="text" 
            className="chat-input-pill"
            placeholder={t('chat.placeholder')}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyPress={(e) => e.key === 'Enter' && handleSend()}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                if (editingMsg) {
                  setEditingMsg(null);
                  setInputText('');
                } else if (replyingTo) {
                  setReplyingTo(null);
                }
              }
            }}
            onBlur={handleBlur}
          />
          <button className="send-action-btn" onClick={handleSend} disabled={!inputText.trim() && !pendingImage}>
            <Send size={24} />
          </button>
        </footer>
      </div>

      {/* Saída expressa da sala (só existe dentro da sala de chat). */}
      <SideTab
        side="left"
        variant="white"
        icon={<LogOut size={14} />}
        label="Sair"
        onAction={() => setShowLeaveConfirm(true)}
      />

      {showLeaveConfirm && (
        <div className="modal-overlay">
           <Card className="modal-popup-card glass-panel">
              <h3>{t('chat.leave_confirm_title')}</h3>
              <p>{t('chat.leave_confirm_msg')}</p>
              <div className="modal-btns">
                <Button variant="secondary" onClick={() => setShowLeaveConfirm(false)}>
                  {t('common.cancel')}
                </Button>
                <Button variant="danger" onClick={confirmLeave} className="danger-btn">
                  {t('common.leave')}
                </Button>
              </div>
           </Card>
        </div>
      )}

      {previewUser && (
        <ProfilePreview 
          user={previewUser} 
          onClose={() => setPreviewUser(null)} 
          onStartChat={() => {
            setActiveDirectChat(previewUser);
            setPreviewUser(null);
          }}
        />
      )}

    </div>
  );
};
