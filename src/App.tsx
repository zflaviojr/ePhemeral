import { useShallow } from 'zustand/react/shallow';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEphemeralStore } from './hooks/useEphemeralStore';
import { Onboarding } from './components/features/Onboarding';
import { Discovery } from './components/features/Discovery';
import { ChatRoom } from './components/features/ChatRoom';
import { Settings } from './components/features/Settings';
import { EditProfile } from './components/features/EditProfile';
import { RoomVerification } from './components/features/RoomVerification';
import { SideTab } from './components/base/SideTab';
import { Home, MessageCircle, ChevronUp, ChevronDown } from 'lucide-react';

type View = 'auth' | 'profile-setup' | 'discovery' | 'chat' | 'settings' | 'edit-profile' | 'room-verification';

function App() {
  const { t } = useTranslation();
  const [navOpen, setNavOpen] = useState(false);
  const { user, activeRoom, pruneMessages, initSocket, pruneRecentInteractions, activeDirectChat, verifyingRoomId, setVerifyingRoomId } = useEphemeralStore(useShallow(s => ({
    user: s.user,
    activeRoom: s.activeRoom,
    pruneMessages: s.pruneMessages,
    initSocket: s.initSocket,
    pruneRecentInteractions: s.pruneRecentInteractions,
    activeDirectChat: s.activeDirectChat,
    verifyingRoomId: s.verifyingRoomId,
    setVerifyingRoomId: s.setVerifyingRoomId,
  })));
  const [currentView, setCurrentView] = useState<View>('auth');

  useEffect(() => {
    initSocket();
  }, [initSocket]);

  // Timer Global para mensagens efêmeras (10 minutos)
  // No demo, vamos rodar a cada 5 segundos para limpar mensagens expiradas
  useEffect(() => {
    const interval = setInterval(() => {
      pruneMessages();
      pruneRecentInteractions();
    }, 5000);
    return () => clearInterval(interval);
  }, [pruneMessages]);

  // Redirecionamento baseado no estado do usuário
  useEffect(() => {
    if (!user) {
      setCurrentView('auth');
    } else if (currentView === 'auth') {
      setCurrentView('discovery');
    }
  }, [user]);

  // Função para renderizar a view atual
  const renderView = () => {
    switch (currentView) {
      case 'auth':
      case 'profile-setup':
        return <Onboarding onViewChange={setCurrentView} />;
      case 'discovery':
        return <Discovery onViewChange={setCurrentView} />;
      case 'chat':
        // A sala fica montada (oculta) em renderView abaixo; sem sala, mostra a descoberta.
        return <Discovery onViewChange={setCurrentView} />;
      case 'settings':
        return <Settings onViewChange={setCurrentView} />;
      case 'edit-profile':
        return <EditProfile onViewChange={setCurrentView} />;
      case 'room-verification':
        return verifyingRoomId ? (
          <RoomVerification 
            roomId={verifyingRoomId} 
            onBack={() => {
              setVerifyingRoomId(null);
              setCurrentView('discovery');
            }} 
          />
        ) : <Discovery onViewChange={setCurrentView} />;
      default:
        return <Discovery onViewChange={setCurrentView} />;
    }
  };

  return (
    <div className="app-container">
      <main className="main-content">
        {/* A sala fica montada enquanto houver sala ativa, para não sair dela ao abrir outra tela */}
        {activeRoom && (
          <div style={{ display: currentView === 'chat' ? 'contents' : 'none' }}>
            <ChatRoom onViewChange={setCurrentView} />
          </div>
        )}
        {!(currentView === 'chat' && activeRoom) && renderView()}
      </main>

      {/* Aba esquerda: abre a tela principal sem sair da sala */}
      {user && activeRoom && currentView === 'chat' && !activeDirectChat && (
        <SideTab
          side="left"
          variant="white"
          icon={<Home size={14} />}
          label="Início"
          onAction={() => setCurrentView('discovery')}
        />
      )}

      {/* Aba direita: volta para a sala de onde partiu */}
      {user && activeRoom && currentView !== 'chat' && !activeDirectChat && (
        <SideTab
          side="right"
          variant="room"
          icon={<MessageCircle size={14} />}
          label="Sala"
          onAction={() => setCurrentView('chat')}
        />
      )}
      
      {/* Navegação inferior para mobile */}
      {user && currentView !== 'chat' && !activeDirectChat && (
        <>
          <nav className={`bottom-nav glass-panel ${navOpen ? 'open' : 'collapsed'}`}>
            <button onClick={() => setCurrentView('discovery')} className={currentView === 'discovery' ? 'active' : ''}>
              {t('rooms.discovery')}
            </button>
            <button onClick={() => setCurrentView('settings')} className={currentView === 'settings' ? 'active' : ''}>
              {t('profile.settings')}
            </button>
            <button className="bottom-nav-toggle" onClick={() => setNavOpen(false)} aria-label="Recolher navegação" title="Recolher">
              <ChevronDown size={18} />
            </button>
          </nav>
          {!navOpen && (
            <button className="bottom-nav-reveal" onClick={() => setNavOpen(true)} aria-label="Mostrar navegação" title="Mostrar navegação">
              <ChevronUp size={16} />
            </button>
          )}
        </>
      )}
    </div>
  );
}

export default App;
