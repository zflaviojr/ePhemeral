import { useShallow } from 'zustand/react/shallow';
import { useEffect, useState } from 'react';
import { useEphemeralStore } from './hooks/useEphemeralStore';
import { Onboarding } from './components/features/Onboarding';
import { Discovery } from './components/features/Discovery';
import { ChatRoom } from './components/features/ChatRoom';
import { Settings } from './components/features/Settings';
import { EditProfile } from './components/features/EditProfile';
import { RoomVerification } from './components/features/RoomVerification';
import { RoomPricing } from './components/features/RoomPricing';

type View = 'auth' | 'profile-setup' | 'discovery' | 'chat' | 'settings' | 'edit-profile' | 'room-pricing' | 'room-verification';

const IDLE_WARNING_MS = INACTIVITY_LIMIT_MS - 60 * 1000; // aviso 1 min antes da remoção

function App() {
  const { user, activeRoom, pruneMessages, initSocket, pruneRecentInteractions, verifyingRoomId, setVerifyingRoomId, markActivity } = useEphemeralStore(useShallow(s => ({
    user: s.user,
    activeRoom: s.activeRoom,
    pruneMessages: s.pruneMessages,
    initSocket: s.initSocket,
    pruneRecentInteractions: s.pruneRecentInteractions,
    verifyingRoomId: s.verifyingRoomId,
    setVerifyingRoomId: s.setVerifyingRoomId,
    markActivity: s.markActivity,
  })));
  const [currentView, setCurrentView] = useState<View>('auth');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    initSocket();
  }, [initSocket]);

  // Atividade do usuário na sala (toque, tecla, rolagem): evita a remoção por inatividade.
  useEffect(() => {
    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const;
    events.forEach(ev => window.addEventListener(ev, markActivity, { passive: true, capture: true }));
    return () => events.forEach(ev => window.removeEventListener(ev, markActivity, { capture: true }));
  }, [markActivity]);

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
      case 'room-pricing':
        return verifyingRoomId ? (
          <RoomPricing
            roomId={verifyingRoomId}
            onBack={() => {
              setVerifyingRoomId(null);
              setCurrentView('discovery');
            }}
            onNext={() => setCurrentView('room-verification')}
          />
        ) : <Discovery onViewChange={setCurrentView} />;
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

    </div>
  );
}

export default App;
