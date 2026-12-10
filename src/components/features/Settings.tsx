import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEphemeralStore } from '../../hooks/useEphemeralStore';
import { Button, Card } from '../base/Base';
import { User, Moon, Sun, ChevronRight, ChevronLeft, X } from 'lucide-react';

interface SettingsProps {
  onViewChange: (view: 'discovery' | 'edit-profile') => void;
}

export const Settings: React.FC<SettingsProps> = ({ onViewChange }) => {
  const { t } = useTranslation();
  const { user } = useEphemeralStore();
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  const toggleDarkMode = () => {
    setIsDarkMode(!isDarkMode);
    document.documentElement.setAttribute('data-theme', !isDarkMode ? 'dark' : 'light');
  };

  const confirmLogout = () => {
    localStorage.clear();
    window.location.reload();
  };

  return (
    <div className="settings-container ph-theme">
      <header className="settings-header">
        <button type="button" className="back-btn" onClick={() => onViewChange('discovery')} aria-label="Voltar">
          <ChevronLeft size={24} />
        </button>
        <h1>{t('profile.settings')}</h1>
        <span className="settings-header-spacer" aria-hidden="true" />
      </header>

      <section className="profile-hero">
        <div className="banner-mock shadow-sm" style={{ backgroundImage: `url(${user?.banner})`, backgroundSize: 'cover' }}></div>
        <div className="profile-info-row">
          <div className="avatar-large" style={{ backgroundImage: `url(${user?.avatar})`, backgroundSize: 'cover' }}>
            {!user?.avatar && user?.name?.[0]}
          </div>
          <div className="text-info">
             <h2>{user?.name}</h2>
             <p>{user?.phone}</p>
          </div>
        </div>
        <Card className="welcome-card glass-panel">
           <p>"{user?.welcomeMessage || 'Bem-vindo ao meu perfil!'}"</p>
        </Card>
      </section>

      <div className="settings-list">
        <Card className="setting-item" onClick={() => onViewChange('edit-profile')}>
           <div className="setting-label">
             <User size={20} />
             <span>{t('profile.edit_profile')}</span>
           </div>
           <ChevronRight size={20} className="chevron-muted" />
        </Card>

        <Card className="setting-item" onClick={toggleDarkMode}>
           <div className="setting-label">
             {isDarkMode ? <Sun size={20} /> : <Moon size={20} />}
             <span>{t('profile.dark_mode')}</span>
           </div>
           <div className={`tab-switch ${isDarkMode ? 'active' : ''}`}>
              <div className="switch-knob"></div>
           </div>
        </Card>

        <Card className="setting-item logout-item" onClick={() => setShowLogoutConfirm(true)}>
           <div className="setting-label danger-text">
             <X size={20} />
             <span>{t('profile.logout', 'Sair do App')}</span>
           </div>
           <ChevronRight size={18} className="danger-text" />
        </Card>
      </div>


      {showLogoutConfirm && (
        <div className="modal-overlay">
           <Card className="modal-popup-card ph-modal">
              <h3 className="modal-title">{t('profile.logout_confirm_title')}</h3>
              <p className="modal-desc">{t('profile.logout_confirm_msg')}</p>
              <div className="modal-btns">
                <Button variant="secondary" onClick={() => setShowLogoutConfirm(false)}>
                  {t('common.cancel')}
                </Button>
                <Button variant="danger" onClick={confirmLogout}>
                  {t('common.leave')}
                </Button>
              </div>
           </Card>
        </div>
      )}

      <style>{`
        .settings-container { flex-shrink: 0; min-height: 100dvh; padding: 0 0 110px; background: var(--pv-bg); font-family: 'Nunito', sans-serif; color: var(--pv-text); }
        .settings-header { position: relative; display: flex; align-items: center; justify-content: space-between; padding: 12px 16px 40px; background: var(--pv-header); color: #fff; }
        .settings-header::after { content: ''; position: absolute; bottom: -20px; left: -10%; right: -10%; height: 40px; background: var(--pv-bg); border-radius: 50% 50% 0 0; }
        .settings-header h1 { font-family: 'Quicksand', sans-serif; font-size: 22px; font-weight: 700; margin: 0; text-align: center; letter-spacing: -0.3px; }
        .settings-header .back-btn { background: rgba(255,255,255,.18); border: none; cursor: pointer; display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: 50%; color: #fff; padding: 0; -webkit-tap-highlight-color: transparent; }
        .settings-header .back-btn:active { transform: scale(.92); }
        .settings-header-spacer { width: 36px; }

        .profile-hero { margin-top: 20px; padding: 0 16px; }
        .banner-mock { height: 120px; background: var(--pv-header); border-radius: 24px; }
        .profile-info-row { display: flex; align-items: flex-end; gap: 14px; margin-top: -40px; padding: 0 14px; }
        .avatar-large { width: 84px; height: 84px; flex-shrink: 0; background: var(--pv-accent-light); border: 4px solid var(--pv-bg); border-radius: 50%; display: flex; align-items: center; justify-content: center; font-family: 'Quicksand', sans-serif; font-size: 1.8rem; font-weight: 700; color: #fff; box-shadow: 0 6px 18px rgba(124,92,191,.25); background-size: cover; background-position: center; }
        .text-info { padding-bottom: 4px; min-width: 0; }
        .text-info h2 { margin: 0; font-family: 'Quicksand', sans-serif; font-size: 1.25rem; font-weight: 700; color: var(--pv-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .text-info p { margin: 2px 0 0; color: var(--pv-sub); font-size: 0.9rem; font-weight: 600; }
        .welcome-card { margin-top: 14px; border-radius: 20px; padding: 14px 16px; background: var(--pv-card) !important; }
        .welcome-card p { margin: 0; font-size: 0.9rem; font-style: italic; color: var(--pv-sub); line-height: 1.4; }

        .settings-list { display: flex; flex-direction: column; gap: 12px; padding: 0 16px; margin-top: 24px; }
        .setting-item { display: flex; justify-content: space-between; align-items: center; cursor: pointer; border-radius: 22px; padding: 16px 18px; background: var(--pv-card) !important; box-shadow: 0 4px 20px rgba(124,92,191,.12) !important; transition: transform 0.2s; }
        .setting-item:active { transform: scale(.98); }
        .setting-label { display: flex; align-items: center; gap: 14px; color: var(--pv-text); font-weight: 700; }
        .setting-label svg { color: var(--pv-accent); }

        .chevron-muted { color: var(--pv-accent); opacity: 0.6; }
        .danger-text { color: #FF7E67 !important; font-weight: 700; }
        .setting-label.danger-text svg { color: #FF7E67; }

        .tab-switch { width: 44px; height: 24px; background: var(--pv-accent-light); border-radius: 12px; position: relative; transition: background 0.3s; }
        .tab-switch.active { background: var(--pv-accent); }
        .switch-knob { width: 20px; height: 20px; background: #fff; border-radius: 50%; position: absolute; top: 2px; left: 2px; transition: transform 0.3s; }
        .tab-switch.active .switch-knob { transform: translateX(20px); }

        .modal-popup-card { text-align: center; max-width: 340px; border-radius: 28px; padding: 28px; }
        .ph-modal { background: var(--pv-card) !important; color: var(--pv-text); }
        .modal-title { margin: 0; font-family: 'Quicksand', sans-serif; font-size: 1.2rem; font-weight: 700; color: var(--pv-text); }
        .modal-desc { font-size: 0.9rem; color: var(--pv-sub); margin: 10px 0 20px; line-height: 1.5; }

        .logout-item { border: 1px solid rgba(255, 126, 103, 0.25); margin-top: 8px; }
        .modal-btns { display: flex; gap: 12px; margin-top: 22px; justify-content: center; }
      `}</style>
    </div>
  );
};
