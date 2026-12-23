import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEphemeralStore } from '../../hooks/useEphemeralStore';
import { Button, Card } from '../base/Base';
import { ArrowLeft, Camera, Trash2 } from 'lucide-react';
import { ImagePositioner, DEFAULT_PHOTO_POS, photoPosCss } from '../base/ImagePositioner';
import type { PhotoPos } from '../base/ImagePositioner';

interface EditProfileProps {
  onViewChange: (view: 'settings') => void;
}

type PhotoField = 'avatar' | 'banner';

// Foto escolhida (ou já salva) aberta no ajuste de posicionamento, antes de ser aplicada ao perfil.
interface PhotoEditing {
  field: PhotoField;
  src: string;
  pos: PhotoPos;
}

export const EditProfile: React.FC<EditProfileProps> = ({ onViewChange }) => {
  const { t } = useTranslation();
  const { user, updateUser } = useEphemeralStore();
  const [formData, setFormData] = useState({
    name: user?.name || '',
    email: user?.email || '',
    welcomeMessage: user?.welcomeMessage || '',
    instagram: user?.instagram || '',
    showInstagram: user?.showInstagram ?? false,
    showWhatsapp: user?.showWhatsapp ?? false,
    avatar: user?.avatar || '',
    banner: user?.banner || '',
    avatarPos: user?.avatarPos ?? DEFAULT_PHOTO_POS,
    bannerPos: user?.bannerPos ?? DEFAULT_PHOTO_POS
  });
  const [editing, setEditing] = useState<PhotoEditing | null>(null);

  const posKeyOf = (field: PhotoField): 'avatarPos' | 'bannerPos' => (field === 'avatar' ? 'avatarPos' : 'bannerPos');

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

  // Câmera: se já há foto, abre o ajuste com ela; se não há, abre o seletor de arquivo.
  const openPhotoEditor = (field: PhotoField) => {
    const src = formData[field];
    if (src) {
      setEditing({ field, src, pos: formData[posKeyOf(field)] });
    } else {
      document.getElementById(`edit-${field}`)?.click();
    }
  };

  const applyPhotoEditing = () => {
    if (!editing) return;
    const { field, src, pos } = editing;
    setFormData(prev => ({ ...prev, [field]: src, [posKeyOf(field)]: pos }));
    setEditing(null);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>, field: PhotoField) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // permite escolher o mesmo arquivo de novo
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
          // Foto nova abre no ajuste, começando centralizada. Só vai ao perfil ao clicar em Aplicar.
          setEditing({ field, src: dataUrl, pos: DEFAULT_PHOTO_POS });
        };
        img.src = event.target?.result as string;
      };
      reader.readAsDataURL(file);
    }
  };

  return (
    <div className="edit-profile-container ph-theme ph-page">
      <header className="ph-page-header">
        <button type="button" className="ph-back-btn" onClick={() => onViewChange('settings')} aria-label="Voltar">
          <ArrowLeft size={22} />
        </button>
        <div className="header-title-wrapper">
          <h2 className="title-main-color">{t('profile.edit_profile')}</h2>
        </div>
        <div style={{ width: 40 }}></div>
      </header>

      <form className="edit-content" onSubmit={handleSubmit}>
        <section className="image-edit">
          <div className="banner-edit shadow-sm" style={{ backgroundImage: `url(${formData.banner})`, backgroundPosition: photoPosCss(formData.bannerPos) }}>
            <input type="file" id="edit-banner" hidden accept="image/*" onChange={(e) => handleFileChange(e, 'banner')} />
            <button type="button" className="edit-img-overlay" onClick={() => openPhotoEditor('banner')}>
              <Camera size={26} />
            </button>
            {formData.banner && (
              <button
                type="button"
                className="banner-remove-btn"
                aria-label="Remover banner"
                title="Remover banner"
                onClick={() => setFormData(prev => ({ ...prev, banner: '' }))}
              >
                <Trash2 size={18} />
              </button>
            )}
          </div>
          <div className="avatar-edit shadow-md" style={{ backgroundImage: `url(${formData.avatar})`, backgroundPosition: photoPosCss(formData.avatarPos) }}>
            <input type="file" id="edit-avatar" hidden accept="image/*" onChange={(e) => handleFileChange(e, 'avatar')} />
            <button type="button" className="edit-img-overlay" onClick={() => openPhotoEditor('avatar')}>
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
            <label className="label-main-color">E-mail</label>
            <input
              className="input-base"
              type="email"
              value={formData.email}
              placeholder="seuemail@exemplo.com"
              onChange={(e) => setFormData({...formData, email: e.target.value})}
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
              Mostrar Instagram no meu perfil
            </label>
            <label className="social-field-row">
              <input type="checkbox" checked={formData.showWhatsapp} onChange={(e) => setFormData({...formData, showWhatsapp: e.target.checked})} />
              Mostrar meu WhatsApp no meu perfil
            </label>
          </div>
          <Button type="submit" fluid>{t('common.save')}</Button>
        </Card>
      </form>

      {editing && (
        <div className="photo-editor-overlay" role="dialog" aria-modal="true" aria-label="Ajustar foto">
          <div className="photo-editor-card">
            <h3 className="photo-editor-title">{editing.field === 'avatar' ? 'Foto de perfil' : 'Banner'}</h3>
            <p className="photo-editor-hint">Arraste a foto para escolher a parte que aparece.</p>
            <div className="photo-editor-stage">
              <ImagePositioner
                shape={editing.field === 'avatar' ? 'circle' : 'rect'}
                size={240}
                height={180}
                src={editing.src}
                value={editing.pos}
                onChange={(pos) => setEditing(prev => (prev ? { ...prev, pos } : prev))}
              />
            </div>
            <div className="photo-editor-actions">
              <button
                type="button"
                className="photo-editor-secondary"
                onClick={() => document.getElementById(`edit-${editing.field}`)?.click()}
              >
                Trocar imagem
              </button>
              <button type="button" className="photo-editor-secondary" onClick={() => setEditing(null)}>
                Cancelar
              </button>
              <button type="button" className="photo-editor-primary" onClick={applyPhotoEditing}>
                Aplicar
              </button>
            </div>
          </div>
        </div>
      )}

      <style>{`

        /* Mesmo padrão visual da tela principal (ph-theme). */
        .edit-profile-container.ph-theme { height: 100%; background: var(--pv-bg); color: var(--pv-text); font-family: 'Nunito', sans-serif; }
        .edit-profile-container.ph-theme .edit-header { background: var(--pv-header); color: #fff; border-radius: 0 0 28px 28px; padding: 14px 16px 24px; margin: 0; backdrop-filter: none; box-shadow: none; }
        .edit-profile-container.ph-theme .edit-header .back-btn { color: #fff; }
        .edit-profile-container.ph-theme .edit-back-icon { color: #fff; }
        .edit-profile-container.ph-theme .title-main-color { color: #fff; font-family: 'Quicksand', sans-serif; font-size: 20px; }
        .edit-profile-container.ph-theme .edit-content { padding-top: 10px; }
        .edit-profile-container.ph-theme .form-card { background: var(--pv-card); border-radius: 24px; padding: 20px; box-shadow: 0 4px 20px rgba(124,92,191,.12); }
        .edit-profile-container.ph-theme .label-main-color { color: var(--pv-accent); opacity: 1; }
        .edit-profile-container.ph-theme .input-base { background: var(--pv-input-bg); color: var(--pv-text); border: 1.5px solid var(--pv-accent-light); border-radius: 16px; font-family: 'Nunito', sans-serif; }
        .edit-profile-container.ph-theme .input-base:focus { border-color: var(--pv-accent); }
        .edit-profile-container.ph-theme .avatar-edit { border: 4px solid var(--pv-bg); }
        .edit-profile-container.ph-theme .banner-edit { background: var(--pv-header); }
        .edit-profile-container.ph-theme .social-field-row { color: var(--pv-sub); }
        .edit-profile-container.ph-theme .social-field-row input { accent-color: var(--pv-accent); }
        .social-field-row { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 0.85rem; color: var(--text-secondary, #666); cursor: pointer; }
        .social-field-row input { width: 16px; height: 16px; accent-color: var(--primary-color); }
        .edit-profile-container { min-height: 100%; display: flex; flex-direction: column; background: var(--pv-bg); color: var(--pv-text); font-family: 'Nunito', sans-serif; }
        .edit-header { display: flex; align-items: center; padding: 15px 20px; gap: 15px; z-index: 100; flex-shrink: 0; background: rgba(248, 249, 250, 0.8); backdrop-filter: blur(10px); }
        .rounded-header { border-bottom-left-radius: 40px; border-bottom-right-radius: 40px; margin: 0 4px; }
        .shadow-glow { box-shadow: 0 10px 30px rgba(0,0,0,0.05); }
        .icon-main-color { color: var(--primary-dark); }
        .title-main-color { color: var(--primary-dark); font-size: 1.1rem; margin: 0; font-weight: 800; }
        .label-main-color { font-size: 0.9rem; color: var(--primary-dark); font-weight: 700; margin-left: 5px; opacity: 0.8; }
        .header-title-wrapper { flex: 1; text-align: center; }
        .edit-content { flex: 1; overflow-y: auto; padding: 25px 20px 120px; -webkit-overflow-scrolling: touch; }
        .image-edit { position: relative; margin-bottom: 60px; }
        .banner-edit { height: 150px; background-color: var(--primary-light); background-size: cover; background-position: center; border-radius: 20px; position: relative; overflow: hidden; }
        .banner-remove-btn { position: absolute; right: 10px; bottom: 10px; z-index: 2; width: 38px; height: 38px; border-radius: 50%; border: none; background: rgba(0,0,0,.45); color: #fff; display: flex; align-items: center; justify-content: center; cursor: pointer; -webkit-tap-highlight-color: transparent; }
        .banner-remove-btn:active { transform: scale(.92); }
        .avatar-edit { width: 100px; height: 100px; background-color: white; background-size: cover; background-position: center; border-radius: 50%; border: 4px solid var(--bg-grey); position: absolute; bottom: -50px; left: 20px; z-index: 5; }
        .edit-img-overlay { position: absolute; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.25); border: none; color: white; display: flex; align-items: center; justify-content: center; opacity: 1; cursor: pointer; border-radius: inherit; }
        .back-btn { background: none; border: none; cursor: pointer; display: flex; align-items: center; padding: 8px; border-radius: 50%; -webkit-tap-highlight-color: transparent; }
        .form-card { display: flex; flex-direction: column; gap: 20px; margin-top: 20px; border-radius: 30px; }
        .form-group { display: flex; flex-direction: column; gap: 8px; }
        .input-base { border: 1px solid var(--border-color); padding: 12px; border-radius: var(--radius-md); outline: none; font-size: 1rem; color: var(--text-main); background: white; -webkit-tap-highlight-color: transparent; }
        textarea.input-base { min-height: 100px; resize: none; }

        /* Ajuste de posição da foto (aparece só ao escolher ou editar a foto). */
        .photo-editor-overlay { position: fixed; inset: 0; z-index: 200; background: rgba(20, 12, 35, .55); display: flex; align-items: center; justify-content: center; padding: 20px; }
        .photo-editor-card { width: 100%; max-width: 340px; background: var(--pv-card, #fff); color: var(--pv-text, #333); border-radius: 24px; padding: 20px; display: flex; flex-direction: column; gap: 12px; align-items: center; box-shadow: 0 12px 40px rgba(0,0,0,.25); font-family: 'Nunito', sans-serif; }
        .photo-editor-title { margin: 0; font-family: 'Quicksand', sans-serif; font-size: 1.05rem; font-weight: 800; color: var(--pv-accent, #7C5CBF); }
        .photo-editor-hint { margin: 0; font-size: .8rem; text-align: center; color: var(--pv-sub, #777); }
        .photo-editor-stage { width: 100%; display: flex; justify-content: center; }
        .photo-editor-stage .ip-frame.ip-rect { width: 100%; }
        .photo-editor-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; width: 100%; }
        .photo-editor-secondary, .photo-editor-primary { border: none; border-radius: 999px; padding: 9px 14px; font-family: 'Nunito', sans-serif; font-weight: 700; cursor: pointer; -webkit-tap-highlight-color: transparent; }
        .photo-editor-secondary { background: var(--pv-input-bg, #f1ecfb); color: var(--pv-accent, #7C5CBF); }
        .photo-editor-primary { background: var(--pv-accent, #7C5CBF); color: #fff; }
      `}</style>
    </div>
  );
};
