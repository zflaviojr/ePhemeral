import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEphemeralStore } from '../../hooks/useEphemeralStore';
import { Button, Card } from '../base/Base';
import { ArrowLeft, Camera } from 'lucide-react';

interface EditProfileProps {
  onViewChange: (view: 'settings') => void;
}

export const EditProfile: React.FC<EditProfileProps> = ({ onViewChange }) => {
  const { t } = useTranslation();
  const { user, updateUser } = useEphemeralStore();
  const [formData, setFormData] = useState({
    name: user?.name || '',
    welcomeMessage: user?.welcomeMessage || '',
    instagram: user?.instagram || '',
    showInstagram: user?.showInstagram ?? false,
    showWhatsapp: user?.showWhatsapp ?? false,
    avatar: user?.avatar || '',
    banner: user?.banner || ''
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      updateUser(formData);
      onViewChange('settings');
    } catch (err) {
      console.error('Erro ao salvar:', err);
      alert('Erro ao salvar. A imagem pode ser muito grande.');
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>, field: 'avatar' | 'banner') => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          const MAX_WIDTH = field === 'banner' ? 800 : 300;
          let width = img.width;
          let height = img.height;

          if (width > MAX_WIDTH) {
            height *= MAX_WIDTH / width;
            width = MAX_WIDTH;
          }

          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx?.drawImage(img, 0, 0, width, height);
          
          const dataUrl = canvas.toDataURL('image/jpeg', 0.7); // Compressing to JPEG 70% quality
          setFormData(prev => ({...prev, [field]: dataUrl}));
        };
        img.src = event.target?.result as string;
      };
      reader.readAsDataURL(file);
    }
  };

  return (
    <div className="edit-profile-container ph-theme">
      <header className="edit-header">
        <button type="button" className="back-btn" onClick={() => onViewChange('settings')}>
          <ArrowLeft size={22} />
        </button>
        <div className="header-title-wrapper">
          <h2>{t('profile.edit_profile')}</h2>
        </div>
        <div style={{ width: 36 }}></div>
      </header>

      <form className="edit-content" onSubmit={handleSubmit}>
        <section className="image-edit">
          <div className="banner-edit shadow-sm" style={{ backgroundImage: `url(${formData.banner})` }}>
            <input type="file" id="edit-banner" hidden accept="image/*" onChange={(e) => handleFileChange(e, 'banner')} />
            <button type="button" className="edit-img-overlay" onClick={() => document.getElementById('edit-banner')?.click()}>
              <Camera size={26} />
            </button>
          </div>
          <div className="avatar-edit shadow-md" style={{ backgroundImage: `url(${formData.avatar})` }}>
            <input type="file" id="edit-avatar" hidden accept="image/*" onChange={(e) => handleFileChange(e, 'avatar')} />
            <button type="button" className="edit-img-overlay" onClick={() => document.getElementById('edit-avatar')?.click()}>
              <Camera size={24} />
            </button>
          </div>
        </section>

        <Card className="form-card">
          <div className="form-group">
            <label className="label-main-color">{t('auth.name')}</label>
            <input 
              className="input-base"
              value={formData.name}
              required
              onChange={(e) => setFormData({...formData, name: e.target.value})}
            />
          </div>
          <div className="form-group">
            <label className="label-main-color">{t('auth.welcome_msg')}</label>
            <textarea 
              className="input-base"
              value={formData.welcomeMessage}
              onChange={(e) => setFormData({...formData, welcomeMessage: e.target.value})}
            />
          </div>
          <div className="form-group">
            <label className="label-main-color">Instagram</label>
            <input
              className="input-base"
              value={formData.instagram}
              placeholder="@seuusuario"
              onChange={(e) => setFormData({...formData, instagram: e.target.value.replace(/^@+/, '').trim()})}
            />
            <label className="social-field-row">
              <input type="checkbox" checked={formData.showInstagram} onChange={(e) => setFormData({...formData, showInstagram: e.target.checked})} />
              Mostrar Instagram no meu cartão
            </label>
            <label className="social-field-row">
              <input type="checkbox" checked={formData.showWhatsapp} onChange={(e) => setFormData({...formData, showWhatsapp: e.target.checked})} />
              Mostrar meu WhatsApp no meu cartão
            </label>
          </div>
          <Button type="submit" fluid>{t('common.save')}</Button>
        </Card>
      </form>

      <style>{`
        .edit-profile-container { flex-shrink: 0; min-height: 100dvh; display: flex; flex-direction: column; background: var(--pv-bg); font-family: 'Nunito', sans-serif; color: var(--pv-text); }
        .edit-header { position: relative; display: flex; align-items: center; padding: 12px 16px 40px; gap: 12px; flex-shrink: 0; background: var(--pv-header); color: #fff; }
        .edit-header::after { content: ''; position: absolute; bottom: -20px; left: -10%; right: -10%; height: 40px; background: var(--pv-bg); border-radius: 50% 50% 0 0; }
        .edit-header h2 { font-family: 'Quicksand', sans-serif; font-size: 22px; font-weight: 700; margin: 0; letter-spacing: -0.3px; color: #fff; }
        .header-title-wrapper { flex: 1; text-align: center; }
        .back-btn { background: rgba(255,255,255,.18); border: none; cursor: pointer; display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 50%; color: #fff; padding: 0; -webkit-tap-highlight-color: transparent; }
        .back-btn:active { transform: scale(.92); }
        .edit-content { padding: 20px 16px 120px; }
        .image-edit { position: relative; margin-bottom: 60px; }
        .banner-edit { height: 150px; background: var(--pv-header); background-size: cover; background-position: center; border-radius: 24px; position: relative; overflow: hidden; }
        .avatar-edit { width: 100px; height: 100px; background-color: var(--pv-accent-light); background-size: cover; background-position: center; border-radius: 50%; border: 4px solid var(--pv-bg); position: absolute; bottom: -50px; left: 20px; z-index: 5; box-shadow: 0 6px 18px rgba(124,92,191,.25); }
        .edit-img-overlay { position: absolute; top: 0; left: 0; right: 0; bottom: 0; background: rgba(124,92,191,0.35); border: none; color: #fff; display: flex; align-items: center; justify-content: center; cursor: pointer; border-radius: inherit; }
        .form-card { display: flex; flex-direction: column; gap: 20px; margin-top: 20px; border-radius: 24px; padding: 22px 18px; background: var(--pv-card) !important; box-shadow: 0 4px 20px rgba(124,92,191,.12) !important; }
        .form-group { display: flex; flex-direction: column; gap: 8px; }
        .label-main-color { font-size: 0.9rem; color: var(--pv-accent); font-weight: 700; margin-left: 5px; }
        .input-base { border: 1.5px solid var(--pv-accent-light); padding: 12px 14px; border-radius: 16px; outline: none; font-family: 'Nunito', sans-serif; font-size: 1rem; color: var(--pv-text); background: var(--pv-input-bg); -webkit-tap-highlight-color: transparent; }
        .input-base::placeholder { color: var(--pv-sub); opacity: .8; }
        .input-base:focus { border-color: var(--pv-accent); }
        textarea.input-base { min-height: 100px; resize: none; }
        .social-field-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 0.88rem; color: var(--pv-sub); font-weight: 600; cursor: pointer; }
        .social-field-row input { width: 16px; height: 16px; accent-color: var(--pv-accent); }
        .form-card .button-primary { background: var(--pv-accent); box-shadow: 0 6px 16px rgba(124,92,191,.35); height: 50px; border-radius: 18px; font-family: 'Quicksand', sans-serif; font-size: 1rem; }
      `}</style>
    </div>
  );
};
