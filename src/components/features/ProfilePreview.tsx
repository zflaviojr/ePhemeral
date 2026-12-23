import React from 'react';
import { X, MessageCircle, Info } from 'lucide-react';

// Telefone brasileiro com DDD: (11) 98765-4321. Outros formatos seguem como foram digitados.
const formatPhone = (raw: string) => {
  const digits = String(raw).replace(/\D/g, '');
  const local = digits.startsWith('55') && digits.length > 11 ? digits.slice(2) : digits;
  if (local.length === 11) return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  if (local.length === 10) return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  return String(raw);
};

const WhatsAppIcon: React.FC<{ size?: number }> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className="inline-icon">
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
  </svg>
);

const InstagramIcon: React.FC<{ size?: number }> = ({ size = 20 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="inline-icon">
    <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
    <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
    <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
  </svg>
);
import { Button, Card } from '../base/Base';

interface ProfilePreviewProps {
  user: any;
  onClose: () => void;
  onStartChat: () => void;
}

export const ProfilePreview: React.FC<ProfilePreviewProps> = ({ user, onClose, onStartChat }) => {
  if (!user) return null;

  return (
    <div className="modal-overlay animate-fade-in">
      <Card className="profile-preview-card glass-panel shadow-glow animate-slide-up">
        <button className="close-preview-btn" onClick={onClose}>
          <X size={20} />
        </button>
        
        <div 
          className="profile-banner-stage"
          style={{ 
            backgroundImage: user.banner ? `url(${user.banner})` : 'linear-gradient(135deg, #8A88FB 0%, #d079ee 100%)',
            backgroundPosition: `${(user.bannerPos?.x ?? 0.5) * 100}% ${(user.bannerPos?.y ?? 0.5) * 100}%`
          } as any}
        />
        
        <div className="profile-content-body">
          <div className="profile-avatar-wrapper">
             <div 
                className="profile-large-avatar"
                style={{ 
                  backgroundImage: user.avatar ? `url(${user.avatar})` : 'none',
                  backgroundColor: user.avatar ? 'transparent' : 'white',
                  backgroundSize: 'cover',
                  backgroundPosition: `${(user.avatarPos?.x ?? 0.5) * 100}% ${(user.avatarPos?.y ?? 0.5) * 100}%`
                } as any}
              >
                {!user.avatar && user.name[0]}
              </div>
          </div>

          <div className="profile-info-text">
            <h2>{user.name}</h2>
            {((user.showWhatsapp && user.phone) || (user.showInstagram && user.instagram)) && (
              <div className="profile-contacts">
                {user.showWhatsapp && user.phone && (
                  <a href={`https://wa.me/${String(user.phone).replace(/\D/g, '')}`} target="_blank" rel="noopener noreferrer" className="social-link contact-row">
                    <span className="contact-icon"><WhatsAppIcon /></span>
                    <span className="contact-text">
                      <small>{formatPhone(user.phone)}</small>
                    </span>
                  </a>
                )}
                {user.showInstagram && user.instagram && (
                  <a href={`https://instagram.com/${encodeURIComponent(user.instagram)}`} target="_blank" rel="noopener noreferrer" className="social-link contact-row">
                    <span className="contact-icon"><InstagramIcon /></span>
                    <span className="contact-text">
                      <small>@{user.instagram}</small>
                    </span>
                  </a>
                )}
              </div>
            )}
            
            <div className="profile-bio-box">
              <Info size={14} className="bio-icon" />
              <p>{user.welcomeMessage || 'Olá! Estou usando o ePhemeral.'}</p>
            </div>
          </div>

          <div className="profile-actions-grid">
            <Button variant="primary" className="start-chat-btn" onClick={onStartChat}>
              <MessageCircle size={20} />
              Conversar Agora
            </Button>
          </div>
        </div>
      </Card>

      <style>{`
        .profile-preview-card {
          width: 100%;
          max-width: 380px;
          border-radius: 40px;
          overflow: hidden;
          padding: 0;
          background: white;
          position: relative;
        }
        
        .close-preview-btn {
          position: absolute;
          top: 15px;
          right: 15px;
          z-index: 20;
          background: rgba(0,0,0,0.3);
          border: none;
          color: white;
          width: 32px;
          height: 32px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          backdrop-filter: blur(10px);
        }

        .social-link { color: var(--primary-color); text-decoration: none; font-weight: 600; }
        /* Os contatos formam um bloco centralizado; o texto de cada linha começa no mesmo ponto. */
        .profile-contacts { display: flex; flex-direction: column; align-items: center; gap: 12px; margin: 4px 0 22px; }
        .contact-row { display: flex; align-items: center; gap: 12px; width: max-content; text-align: left; }
        .contact-icon { width: 40px; height: 40px; flex-shrink: 0; border-radius: 14px; background: rgba(138,136,251,0.12); display: flex; align-items: center; justify-content: center; }
        .contact-text { display: flex; flex-direction: column; min-width: 150px; }
        .contact-text strong { font-size: 0.95rem; color: #333; font-weight: 800; }
        .contact-text small { font-size: 0.85rem; color: #777; font-weight: 600; font-variant-numeric: tabular-nums; }
        .profile-banner-stage {
          height: 140px;
          width: 100%;
          background-size: cover;
          background-position: center;
        }

        .profile-content-body {
          padding: 0 25px 30px;
          text-align: center;
          margin-top: -50px;
        }

        .profile-avatar-wrapper {
          display: inline-block;
          padding: 5px;
          background: white;
          border-radius: 50%;
          margin-bottom: 15px;
          box-shadow: 0 10px 25px rgba(0,0,0,0.1);
        }

        .profile-large-avatar {
          width: 100px;
          height: 100px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 2.5rem;
          font-weight: 800;
          color: var(--primary-color);
          background-size: cover;
          background-position: center;
        }

        .profile-info-text h2 {
          margin: 0;
          font-size: 1.6rem;
          font-weight: 800;
          color: var(--primary-color) !important;
        }

        /* Bloco centralizado na tela; as linhas são alinhadas à esquerda e partem do mesmo ponto. */
        .profile-contacts {
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          gap: 8px;
          width: fit-content;
          margin: 6px auto 20px;
        }
        .profile-contact-row {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 0.95rem;
          text-align: left;
        }
        .profile-contact-row .inline-icon { flex-shrink: 0; }

        .profile-bio-box {
          background: #f8f9fa;
          padding: 15px;
          border-radius: 20px;
          margin: 0 0 25px;
          display: flex;
          gap: 10px;
          text-align: left;
          align-items: flex-start;
        }

        .profile-bio-box p {
          margin: 0;
          font-size: 0.9rem;
          color: #555;
          line-height: 1.4;
        }

        .bio-icon {
          color: var(--primary-color);
          margin-top: 3px;
          flex-shrink: 0;
        }

        .start-chat-btn {
          width: 100%;
          height: 55px;
          border-radius: 20px;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 10px;
          font-size: 1.1rem;
          font-weight: 700;
          box-shadow: 0 8px 20px rgba(138,136,251,0.3);
        }

        .animate-fade-in { animation: fadeIn 0.3s ease-out; }
        .animate-slide-up { animation: slideUp 0.4s cubic-bezier(0.16, 1, 0.3, 1); }

        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes slideUp {
          from { transform: translateY(50px); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
        }
      `}</style>
    </div>
  );
};
