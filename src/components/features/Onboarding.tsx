import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEphemeralStore } from '../../hooks/useEphemeralStore';
import { Button, Card } from '../base/Base';
import { Camera, Image as ImageIcon, Check } from 'lucide-react';
import { compressImage } from '../../utils/compressImage';
import { PhotoEditor } from '../base/PhotoEditor';

type PhotoField = 'avatar' | 'banner';

// Foto de perfil oculta por enquanto (fase de testes). O código fica aqui: basta voltar para true.
const SHOW_AVATAR_UPLOAD = true;
// Botão de banner oculto por enquanto (fase de testes). O código fica aqui.
const SHOW_BANNER_UPLOAD = false;

interface OnboardingProps {
  onViewChange: (view: 'discovery') => void;
}

export const Onboarding: React.FC<OnboardingProps> = ({ onViewChange }) => {
  const { t } = useTranslation();
  const setUser = useEphemeralStore((state) => state.setUser);
  const [step, setStep] = useState<'phone' | 'profile'>('phone');
  // Foto escolhida, aberta no ajuste de posição/zoom antes de ser aplicada ao perfil.
  const [editing, setEditing] = useState<{ field: PhotoField; src: string } | null>(null);
  const [formData, setFormData] = useState({
    phone: '',
    name: '',
    welcomeMessage: '',
    instagram: '',
    showInstagram: false,
    showWhatsapp: false,
    avatar: '',
    banner: ''
  });

  const handleIdentify = () => {
    if (formData.phone.length > 5) {
      setStep('profile');
    }
  };

  const handleFinish = () => {
    if (formData.name) {
      setUser({
        id: Math.random().toString(36).substr(2, 9),
        ...formData
      });
      onViewChange('discovery');
    }
  };

  return (
    <div className="onboarding-container">
      {editing && (
        <PhotoEditor
          src={editing.src}
          shape={editing.field === 'avatar' ? 'circle' : 'rect'}
          title={editing.field === 'avatar' ? 'Foto de perfil' : 'Banner'}
          outMaxW={editing.field === 'avatar' ? 300 : 800}
          onApply={(dataUrl) => {
            setFormData((prev) => ({ ...prev, [editing.field]: dataUrl }));
            setEditing(null);
          }}
          onCancel={() => setEditing(null)}
          onReplace={() => document.getElementById(`${editing.field}-input`)?.click()}
        />
      )}
      <div className="brand-section">
        <h1>{t('common.app_name')}</h1>
        <p className="subtitle">{t('auth.subtitle')}</p>
      </div>

      <Card className="onboarding-card ph-theme ph-page">
        {step === 'phone' ? (
          <div className="step-content">
            <h2>{t('auth.welcome')}</h2>
            <p>{t('auth.identify_desc', 'Identifique-se para começar:')}</p>
            <input 
              className="input-base"
              type="tel" 
              placeholder={t('auth.phone_placeholder')}
              value={formData.phone}
              onChange={(e) => setFormData({...formData, phone: e.target.value})}
            />
            <Button onClick={handleIdentify} variant="primary" fluid>{t('auth.identify')}</Button>
          </div>
        ) : (
          <div className="step-content">
            <h2>{t('auth.creating_profile')}</h2>
            
            <div className="form-group">
              <label className="label-main-color">Nome de Exibição</label>
              <input 
                className="input-base"
                type="text" 
                placeholder="Seu nome"
                value={formData.name}
                onChange={(e) => setFormData({...formData, name: e.target.value})}
              />
            </div>

            <div className="form-group">
              <label className="label-main-color">{t('auth.welcome_msg')}</label>
              <textarea 
                className="input-base"
                placeholder="Uma frase para seu perfil"
                value={formData.welcomeMessage}
                onChange={(e) => setFormData({...formData, welcomeMessage: e.target.value})}
              />
            </div>

            <div className="form-group">
              <label className="label-main-color">Instagram</label>
              <input
                className="input-base"
                type="text"
                placeholder="@seuusuario"
                value={formData.instagram}
                onChange={(e) => setFormData({...formData, instagram: e.target.value.replace(/^@+/, '').trim().toLowerCase()})}
              />
              <label className="social-field-row">
                <input type="checkbox" checked={formData.showInstagram} onChange={(e) => setFormData({...formData, showInstagram: e.target.checked})} />
                Mostrar Instagram no meu perfil
              </label>
              <label className="social-field-row">
                <input type="checkbox" checked={formData.showWhatsapp} onChange={(e) => setFormData({...formData, showWhatsapp: e.target.checked})} />
                Mostrar meu WhatsApp no meu perfil
              </label>
            </div>

            <div className="profile-uploads-grid">
               {SHOW_AVATAR_UPLOAD && (
               <div className="upload-item">
                 <input 
                   type="file" 
                   id="avatar-input" 
                   hidden 
                   accept="image/*" 
                   onChange={(e) => {
                     const file = e.target.files?.[0];
                     if (file) {
                       // Abre o ajuste (arrastar e zoom). A foto final é recortada e comprimida ao aplicar.
                       compressImage(file, 800, 0.9).then((src) => setEditing({ field: 'avatar', src }));
                     }
                   }}
                 />
                 <button 
                   className={`upload-circle-btn ${formData.avatar ? 'success' : 'primary'}`}
                   onClick={() => document.getElementById('avatar-input')?.click()}
                 >
                   {formData.avatar ? <Check size={24} /> : <Camera size={24} />}
                   <span>{t('auth.upload_avatar', 'Foto')}</span>
                 </button>
               </div>
               )}
               <div className="upload-item" style={SHOW_BANNER_UPLOAD ? undefined : { display: 'none' }}>
                 <input 
                   type="file" 
                   id="banner-input" 
                   hidden 
                   accept="image/*" 
                   onChange={(e) => {
                     const file = e.target.files?.[0];
                     if (file) {
                       compressImage(file, 800, 0.9).then((src) => setEditing({ field: 'banner', src }));
                     }
                   }}
                 />
                 <button 
                   className={`upload-banner-btn ${formData.banner ? 'success' : 'secondary'}`}
                   onClick={() => document.getElementById('banner-input')?.click()}
                 >
                   {formData.banner ? <Check size={20} /> : <ImageIcon size={20} />}
                   <span>{t('auth.upload_banner', 'Banner')}</span>
                 </button>
               </div>
            </div>

            <Button onClick={handleFinish} variant="primary" fluid>{t('auth.finish')}</Button>
          </div>
        )}
      </Card>
      
      <style>{`
        .social-field-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 0.85rem; color: var(--pv-sub, var(--text-secondary, #666)); cursor: pointer; }
        .social-field-row input { width: 16px; height: 16px; accent-color: var(--pv-accent, var(--primary-color)); }

        .onboarding-container { height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: var(--space-lg); background: linear-gradient(135deg, var(--primary-light) 0%, var(--bg-grey) 100%); font-family: 'Inter', sans-serif; }
        .brand-section { text-align: center; margin-bottom: var(--space-xl); }
        .brand-section h1 { color: var(--pv-accent, #7c5cbf); font-size: 3.5rem; margin: 0; font-weight: 900; letter-spacing: -2px; }
        .subtitle { color: var(--pv-sub, #6b5a8a); font-weight: 600; font-size: 1.1rem; }

        /* Cartão de formulário: mesmo padrão visual da Edição de Perfil (paleta ph-theme). */
        .onboarding-card { width: 100%; max-width: 400px; padding: 30px; border-radius: 32px; animation: slideUp 0.6s cubic-bezier(0.175, 0.885, 0.32, 1.275); }
        /* Mesmas medidas e cores do formulário de Editar Perfil. */
        .onboarding-card.ph-theme { background: var(--pv-card); color: var(--pv-text); border: none; box-shadow: 0 4px 20px rgba(124,92,191,.12); border-radius: 24px; padding: 20px; font-family: 'Nunito', sans-serif; }
        .onboarding-card.ph-theme .input-base { background: var(--pv-input-bg); color: var(--pv-text); border: 1.5px solid var(--pv-accent-light); border-radius: 16px; padding: 12px; font-family: 'Nunito', sans-serif; font-size: 1rem; outline: none; }
        .onboarding-card.ph-theme .input-base:focus { border-color: var(--pv-accent); }
        .onboarding-card.ph-theme textarea.input-base { min-height: 100px; resize: none; }

        .step-content { display: flex; flex-direction: column; gap: 20px; }
        .step-content h2 { margin: 0; color: var(--pv-accent); font-size: 20px; font-weight: 700; font-family: 'Quicksand', sans-serif; }
        .step-content p { color: var(--pv-sub); font-size: 0.9rem; margin-top: -10px; }

        .form-group { display: flex; flex-direction: column; gap: 8px; }
        .form-group label { font-size: 0.9rem; font-weight: 700; color: #000000; margin-left: 5px; }
        /* Opções de checkbox não são rótulos de campo: mesmo texto da Edição de Perfil. */
        .onboarding-card.ph-theme .social-field-row { font-size: 0.85rem; font-weight: 400; color: var(--pv-sub); margin-left: 0; }
        .onboarding-card.ph-theme .social-field-row input { accent-color: var(--pv-accent); }
        
        .profile-uploads-grid { display: flex; gap: 15px; align-items: center; margin: 10px 0; }
        .upload-item { flex: 1; display: flex; flex-direction: column; align-items: center; }
        
        .upload-circle-btn, .upload-banner-btn { border: none; cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; transition: all 0.3s; width: 100%; border-radius: 20px; padding: 15px; font-weight: 700; font-size: 0.8rem; }
        
        .upload-circle-btn.primary { background: var(--pv-accent); color: white; }
        .upload-banner-btn.secondary { background: var(--pv-input-bg); color: var(--pv-accent); border: 1.5px solid var(--pv-accent-light); }
        .success { background: #4CAF50 !important; color: white !important; }
        
        @keyframes slideUp {
          from { transform: translateY(40px); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
        }
      `}</style>
    </div>
  );
};
