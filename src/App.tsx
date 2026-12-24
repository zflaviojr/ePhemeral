import { useShallow } from 'zustand/react/shallow';
import { useEffect, useState } from 'react';
import { useEphemeralStore } from './hooks/useEphemeralStore';
import { useLocationWatch } from './hooks/useLocationWatch';
import { Onboarding } from './components/features/Onboarding';
import { Discovery } from './components/features/Discovery';
import { ChatRoom } from './components/features/ChatRoom';
import { Settings } from './components/features/Settings';
import { EditProfile } from './components/features/EditProfile';
import { RoomVerification } from './components/features/RoomVerification';
import { SideTab } from './components/base/SideTab';
import { LogOut } from 'lucide-react';
import { INACTIVITY_LIMIT_MS } from './hooks/useEphemeralStore';
import { RoomPricing } from './components/features/RoomPricing';

type View = 'auth' | 'profile-setup' | 'discovery' | 'chat' | 'settings' | 'edit-profile' | 'room-pricing' | 'room-verification';

const IDLE_WARNING_MS = INACTIVITY_LIMIT_MS - 60 * 1000; // aviso 1 min antes da remoção

function App() {
  const { user, activeRoom, pruneMessages, initSocket, pruneRecentInteractions, activeDirectChat, verifyingRoomId, setVerifyingRoomId, notice, setNotice, setLeavePromptOpen, touchRoomActivity, lastRoomActivityAt } = useEphemeralStore(useShallow(s => ({
    user: s.user,
    activeRoom: s.activeRoom,
    pruneMessages: s.pruneMessages,
    initSocket: s.initSocket,
    pruneRecentInteractions: s.pruneRecentInteractions,
    activeDirectChat: s.activeDirectChat,
    verifyingRoomId: s.verifyingRoomId,
    setVerifyingRoomId: s.setVerifyingRoomId,
    notice: s.notice,
    setNotice: s.setNotice,
    setLeavePromptOpen: s.setLeavePromptOpen,
    touchRoomActivity: s.touchRoomActivity,
    lastRoomActivityAt: s.lastRoomActivityAt,
  })));
  const [currentView, setCurrentView] = useState<View>('auth');
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    initSocket();
  }, [initSocket]);

  // Atividade na sala: qualquer toque, tecla ou rolagem no app mantém o usuário na sala.
  useEffect(() => {
    if (!activeRoom) return;
    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const;
    const onActivity = () => touchRoomActivity();
    events.forEach(e => window.addEventListener(e, onActivity, { capture: true, passive: true }));
    return () => events.forEach(e => window.removeEventListener(e, onActivity, { capture: true }));
  }, [activeRoom, touchRoomActivity]);

  // Relógio para o aviso de inatividade (checa a cada 10 s, só com sala ativa).
  useEffect(() => {
    if (!activeRoom) return;
    const id = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(id);
  }, [activeRoom]);

  // Saiu da sala (ex.: removido por inatividade) estando no chat: volta para a descoberta.
  useEffect(() => {
    if (!activeRoom && currentView === 'chat') setCurrentView('discovery');
  }, [activeRoom, currentView]);

  // Aviso some sozinho depois de alguns segundos.
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(id);
  }, [notice, setNotice]);

  const idleWarning = !!activeRoom && now - lastRoomActivityAt > IDLE_WARNING_MS;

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

  // Localização observada enquanto o usuário estiver logado (descoberta e dentro das salas).
  useLocationWatch(!!user);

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

      {/* Aba de saída: existe só dentro da sala (fixa ou efêmera), não em conversa privada nem nas outras telas */}
      {user && activeRoom && currentView === 'chat' && !activeDirectChat && (
        <SideTab
          side="left"
          variant="white"
          icon={<LogOut size={14} />}
          label="Sair"
          onAction={() => setLeavePromptOpen(true)}
        />
      )}

      {idleWarning && (
        <div className="app-toast app-toast-warning" role="status">
          Sem atividade há 9 minutos. Toque na tela para continuar na sala.
        </div>
      )}

      {notice && !idleWarning && (
        <button type="button" className="app-toast" onClick={() => setNotice(null)} role="status">
          {notice}
        </button>
      )}

      <style>{`
        .app-toast { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); width: min(440px, calc(100% - 32px)); z-index: 3000; background: #2d1b4e; color: #fff; border: none; border-radius: 16px; padding: 12px 16px; font: 700 13px 'Nunito', sans-serif; box-shadow: 0 10px 30px rgba(45,27,78,.35); text-align: center; cursor: pointer; }
        .app-toast-warning { background: #7c5cbf; cursor: default; }
      `}</style>
    </div>
  );
}

export default App;
