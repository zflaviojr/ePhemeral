import { useState, useRef, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useEphemeralStore } from '../../hooks/useEphemeralStore';
import { ArrowLeft, Send, Image as ImageIcon, Info, X } from 'lucide-react';
import { LikeButton } from './LikeButton';
import { OwnMessageActions } from './OwnMessageActions';
import { ProfilePreview } from './ProfilePreview';

interface DirectChatProps {
  onBack: () => void;
}

export const DirectChat: React.FC<DirectChatProps> = ({ onBack }) => {
  const { t } = useTranslation();
  const { activeDirectChat, directMessages, addDirectMessage, user, toggleDirectLike, editDirectMessage, deleteDirectMessage } = useEphemeralStore();
  const [inputText, setInputText] = useState('');
  const [editingMsg, setEditingMsg] = useState<{ id: string; text: string } | null>(null);
  const [replyingTo, setReplyingTo] = useState<{ id: string; senderName: string; text: string; type: 'text' | 'media' } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [isLeaving, setIsLeaving] = useState(false);
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [viewerImage, setViewerImage] = useState<string | null>(null);
  const [isAutoScrollEnabled, setIsAutoScrollEnabled] = useState(true);
  const [previewUser, setPreviewUser] = useState<any | null>(null);
  
  const scrollRef = useRef<HTMLDivElement>(null);
  // Ref próprio de cada instância: a DM pode estar montada duas vezes (cópia oculta em App/ChatRoom
  // e a visível em Discovery), e getElementById('direct-file') pegava a oculta.
  const fileInputRef = useRef<HTMLInputElement>(null);

  const messages = activeDirectChat ? (directMessages[activeDirectChat.id] || []) : [];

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

  const handleSend = () => {
    if (editingMsg && activeDirectChat) {
      const clean = inputText.trim();
      if (clean && clean !== editingMsg.text) {
        editDirectMessage(editingMsg.id, clean, activeDirectChat.id);
      }
      setEditingMsg(null);
      setInputText('');
      return;
    }
    if ((inputText.trim() || pendingImage) && user && activeDirectChat) {
      const tempId = 'temp-' + Math.random().toString(36).substr(2, 9);
      const newMsg = {
        id: tempId,
        senderId: user.id,
        senderName: user.name,
        senderAvatar: user.avatar,
        senderAvatarPos: user.avatarPos,
        recipientId: activeDirectChat.id,
        text: inputText,
        type: (pendingImage ? 'media' : 'text') as 'media' | 'text',
        mediaUrl: pendingImage || undefined,
        replyTo: replyingTo || undefined
      };

      addDirectMessage(newMsg);
      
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

  const handleExit = () => {
    setIsLeaving(true);
    setTimeout(() => {
      onBack();
    }, 400);
  };

  if (!activeDirectChat) return null;

  return (
    <div className={`chat-container ph-theme ${isLeaving ? 'animate-leave' : ''}`}>
      <header className="chat-header glass-panel rounded-header shadow-glow">
        <button className="ph-back-btn" onClick={handleExit} aria-label="Voltar">
          <ArrowLeft size={22} />
        </button>
        <div className="direct-header-info">
          <div 
            className="direct-header-avatar"
            onClick={() => setPreviewUser(activeDirectChat)}
            style={{ 
              backgroundImage: activeDirectChat.avatar ? `url(${activeDirectChat.avatar})` : 'none',
              backgroundColor: activeDirectChat.avatar ? 'transparent' : 'white',
              backgroundSize: 'cover',
              cursor: 'pointer',
              backgroundPosition: `${(activeDirectChat.avatarPos?.x ?? 0.5) * 100}% ${(activeDirectChat.avatarPos?.y ?? 0.5) * 100}%`
            } as any}
          >
            {!activeDirectChat.avatar && activeDirectChat.name[0]}
          </div>
          <div className="room-info-header">
            <h2>{activeDirectChat.name}</h2>
            <div className="room-meta">
              <span className="room-type-tag">Privado</span>
              <span className="creator-header-tag">Efêmero • 10m</span>
            </div>
          </div>
        </div>
      </header>

      <div className="chat-body-v-layout">
        <div className="chat-messages-area" ref={scrollRef} onScroll={handleScroll}>
          <div className="ephemeral-alert-pill">
            <span className="info-icon-wrapper"><Info size={12} /></span>
            <span>Mensagens somem em 10 minutos.</span>
          </div>
          
          {messages.length === 0 && (
            <div className="empty-chat-state">
               <div className="empty-bubble">Diga olá para {activeDirectChat.name}! 👋</div>
            </div>
          )}

          {messages.map((msg) => {
            const age = Date.now() - msg.timestamp;
            const isDissolving = age > (10 * 60 * 1000) - 8000;
            const isOwn = msg.senderId === user?.id;
            
            return (
              <div key={msg.id} className={`msg-row ${isOwn ? 'row-own' : ''}`}>
                <div className={`msg-wrapper ${isOwn ? 'msg-own' : ''} ${isDissolving ? 'msg-dissolve' : ''}`}>
                  <OwnMessageActions
                    enabled={isOwn && !!activeDirectChat}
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
                    onDelete={() => activeDirectChat && deleteDirectMessage(msg.id, activeDirectChat.id)}
                  >
                  <div className={`msg-bubble shadow-sm`}>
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
                      onToggle={() => activeDirectChat && toggleDirectLike(msg.id, activeDirectChat.id)}
                    />
                  </div>
                </div>
              </div>
            );
          })}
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
          <input ref={fileInputRef} type="file" hidden accept="image/*" onChange={handleFileChange} />
          <button className="footer-action" onClick={() => fileInputRef.current?.click()}>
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
          />
          <button className="send-action-btn" onClick={handleSend} disabled={!inputText.trim() && !pendingImage}>
            <Send size={24} />
          </button>
        </footer>
      </div>

      {previewUser && (
        <ProfilePreview
          user={previewUser}
          onClose={() => setPreviewUser(null)}
          onStartChat={() => setPreviewUser(null)}
        />
      )}

    </div>
  );
};
