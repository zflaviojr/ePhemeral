import { useShallow } from 'zustand/react/shallow';
import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useEphemeralStore, getUserColor, DURATION_OPTIONS, type DurationKey } from '../../hooks/useEphemeralStore';
import { Button } from '../base/Base';
import { MapPin, Plus, X, ChevronRight, Trash2, Settings } from 'lucide-react';
import { DirectChat } from './DirectChat';
import { RoomScene } from '../base/RoomScene';

interface DiscoveryProps {
  onViewChange: (view: 'chat' | 'settings' | 'room-pricing') => void;
}

export const Discovery: React.FC<DiscoveryProps> = ({ onViewChange }) => {
  const { t } = useTranslation();
  const { rooms, setActiveRoom, addRoom, recentInteractions, pruneRecentInteractions, setLocation, location, user, activeDirectChat, setActiveDirectChat, unreadDirectMessages, notice, setNotice } = useEphemeralStore(useShallow(s => ({
    notice: s.notice,
    setNotice: s.setNotice,
    rooms: s.rooms,
    setActiveRoom: s.setActiveRoom,
    addRoom: s.addRoom,
    recentInteractions: s.recentInteractions,
    pruneRecentInteractions: s.pruneRecentInteractions,
    setLocation: s.setLocation,
    location: s.location,
    user: s.user,
    activeDirectChat: s.activeDirectChat,
    setActiveDirectChat: s.setActiveDirectChat,
    unreadDirectMessages: s.unreadDirectMessages,
  })));
  const [showCreateModal, setShowCreateModal] = React.useState(false);
  const [createType, setCreateType] = React.useState<'fixed' | 'adhoc'>('adhoc');
  const [newRoomName, setNewRoomName] = React.useState('');
  const [newRoomRadius, setNewRoomRadius] = React.useState(10);
  const [newRoomDuration, setNewRoomDuration] = React.useState<DurationKey>('24h');
  const [locationError, setLocationError] = React.useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = React.useState(false);
  const [showFixedList, setShowFixedList] = React.useState(true);
  const [showAdhocList, setShowAdhocList] = React.useState(true);
  const [roomToDelete, setRoomToDelete] = React.useState<string | null>(null);

  // Localização: watchPosition em alta precisão. IP só entra como último recurso, marcado como aproximado.
  const LAST_LOC_KEY = 'ephemeral-last-location';
  const LAST_LOC_MAX_AGE = 2 * 60 * 60 * 1000;
  const GOOD_ACCURACY_M = 100;
  const IP_DELAY_MS = 20000;
  const FRESH_GPS_MS = 60 * 1000;
  const watchIdRef = React.useRef<number | null>(null);
  const ipTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastGpsAtRef = React.useRef<number>(0);

  const currentLocation = () => useEphemeralStore.getState().location;

  const fetchIPLocation = async (): Promise<{ lat: number; lng: number } | null> => {
    const sources: Array<() => Promise<{ latitude?: string | number; longitude?: string | number }>> = [
      () => fetch('https://get.geojs.io/v1/ip/geo.json').then(r => r.json()),
      () => fetch('https://ipapi.co/json/').then(r => r.json()),
    ];
    for (const load of sources) {
      try {
        const d = await load();
        const lat = Number(d.latitude);
        const lng = Number(d.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
      } catch {
        // Tenta a próxima fonte.
      }
    }
    return null;
  };

  const fallbackToIP = async () => {
    const cur = currentLocation();
    if (cur && !cur.approx) return; // Já há posição precisa: não troca por IP.
    const ip = await fetchIPLocation();
    if (currentLocation() && !currentLocation()?.approx) return;
    if (ip) {
      setLocation({ ...ip, approx: true });
    } else {
      setLocationError('Localização indisponível');
    }
  };

  const stopWatch = React.useCallback(() => {
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    if (ipTimerRef.current) {
      clearTimeout(ipTimerRef.current);
      ipTimerRef.current = null;
    }
  }, []);

  const requestLocation = React.useCallback(() => {
    if (!('geolocation' in navigator)) {
      setLocationError('Não suportada pelo navegador');
      void fallbackToIP();
      return;
    }
    stopWatch();
    setLocationError('Obtendo GPS...');

    // Mostra a última posição precisa (recente) enquanto o GPS não responde.
    if (!currentLocation()) {
      try {
        const saved = JSON.parse(localStorage.getItem(LAST_LOC_KEY) ?? 'null');
        if (saved && Date.now() - saved.at < LAST_LOC_MAX_AGE) {
          setLocation({ lat: saved.lat, lng: saved.lng, accuracy: saved.accuracy, approx: false });
        }
      } catch {
        // Dado inválido no storage: ignora.
      }
    }

    const hasFreshGps = () => Date.now() - lastGpsAtRef.current < FRESH_GPS_MS;

    const onFix = (pos: GeolocationPosition) => {
      const { latitude: lat, longitude: lng, accuracy } = pos.coords;
      const cur = currentLocation();
      // Aceita a leitura se não há posição, se a atual é IP, se esta é igual ou mais precisa, ou se a atual está velha.
      const better = !cur || cur.approx || accuracy <= (cur.accuracy ?? Infinity) || !hasFreshGps();
      if (!better) return;
      lastGpsAtRef.current = Date.now();
      setLocation({ lat, lng, accuracy, approx: false });
      setLocationError(null);
      if (ipTimerRef.current) {
        clearTimeout(ipTimerRef.current);
        ipTimerRef.current = null;
      }
      if (accuracy <= GOOD_ACCURACY_M) {
        localStorage.setItem(LAST_LOC_KEY, JSON.stringify({ lat, lng, accuracy, at: Date.now() }));
      }
    };

    const onError = (err: GeolocationPositionError) => {
      console.error('Localização falhou:', err.code, err.message);
      if (err.code === 1) {
        // Permissão negada: para de observar e usa IP como aproximação.
        stopWatch();
        setLocationError('Permissão negada. Libere a localização nas configurações do navegador e toque em ↺');
        void fallbackToIP();
        return;
      }
      // Sem sinal ou tempo esgotado: continua observando e usa IP se o GPS não responder a tempo.
      setLocationError(err.code === 3 ? 'GPS sem resposta' : 'GPS indisponível');
      if (!ipTimerRef.current && !hasFreshGps()) {
        ipTimerRef.current = setTimeout(() => { ipTimerRef.current = null; void fallbackToIP(); }, IP_DELAY_MS);
      }
    };

    watchIdRef.current = navigator.geolocation.watchPosition(onFix, onError, {
      enableHighAccuracy: true,
      timeout: 30000,
      maximumAge: 15000,
    });
    if (!hasFreshGps()) {
      ipTimerRef.current = setTimeout(() => { ipTimerRef.current = null; void fallbackToIP(); }, IP_DELAY_MS);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setLocation, stopWatch]);

  useEffect(() => {
    requestLocation();
    return () => stopWatch();
  }, [requestLocation, stopWatch]);

  useEffect(() => {
    const interval = setInterval(pruneRecentInteractions, 60000);
    return () => clearInterval(interval);
  }, [pruneRecentInteractions]);

  // Calcula a distância em KM usando a fórmula de Haversine
  const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
      0.5 - Math.cos(dLat)/2 +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      (1 - Math.cos(dLon))/2;
    return R * 2 * Math.asin(Math.sqrt(a));
  };

  const handleJoinRoom = (room: any) => {
    if (!room) return;
    setActiveRoom(room);
    onViewChange('chat');
  };

  const handleCreateRoom = () => {
    if (newRoomName.trim() && user) {
      addRoom({
        id: Math.random().toString(36).substr(2, 9),
        name: newRoomName,
        type: createType,
        distance: 0,
        radius: newRoomRadius,
        durationKey: createType === 'fixed' ? newRoomDuration : undefined,
        expiresAt: createType === 'adhoc' ? Date.now() + 3600000 : undefined,
        isVerified: false,
        isPending: false,
        createdBy: user.name,
        lat: location?.lat,
        lng: location?.lng
      });
      setNewRoomName('');
      setShowCreateModal(false);
    }
  };

  // Filtra salas que estão num raio de 100m (0.1km)
  const nearbyAdhocRooms = rooms.filter(r => {
    if (r.type !== 'adhoc') return false;
    if (!location || location.approx || !r.lat || !r.lng) return true;
    const dist = calculateDistance(location.lat, location.lng, r.lat, r.lng);
    return dist <= 0.1;
  });

  const nearbyFixedRooms = rooms.filter(r => {
    if (r.type !== 'fixed') return false;
    if (!location || location.approx || !r.lat || !r.lng) return true;
    const dist = calculateDistance(location.lat, location.lng, r.lat, r.lng);
    const radiusLimit = (r.radius || 50) / 1000;
    const isOwner = r.createdBy === user?.name;
    const isWithinRange = dist <= radiusLimit;
    return isWithinRange && (r.isVerified || isOwner);
  });

  if (activeDirectChat) {
    return <DirectChat onBack={() => setActiveDirectChat(null)} />;
  }

  const countOf = (r: any) => r.participantCount ?? r.participants?.length ?? 0;

  return (
    <div className="discovery-container ph-theme">
      <header className="pv-header">
        <div className="pv-header-top">
          <div className="pv-titles">
            <h1>ePhemeral</h1>
            <div className="pv-location">
              <MapPin size={13} />
              {location ? (
                <span
                  onClick={locationError ? requestLocation : undefined}
                  className={locationError ? 'clickable' : undefined}
                  title={locationError ?? undefined}
                >
                  {`${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}`}
                  {location.approx ? ' (aprox., IP)' : location.accuracy ? ` ±${Math.round(location.accuracy)} m` : ''}
                  {locationError ? ` · ${locationError} ↺` : ''}
                </span>
              ) : locationError && !locationError.includes('Obtendo') ? (
                <span onClick={requestLocation} className="clickable" title="Tentar novamente">
                  {locationError.replace('GPS: ', '')} ↺
                </span>
              ) : (
                <span>{locationError ?? 'Sincronizando...'}</span>
              )}
            </div>
          </div>
          <div
            className="pv-avatar"
            style={{ backgroundImage: user?.avatar ? `url(${user.avatar})` : 'none' } as any}
          >
            {!user?.avatar && (user?.name?.[0] ?? '?')}
          </div>
        </div>
        <button type="button" className="pv-settings-btn" onClick={() => onViewChange('settings')} aria-label="Configurações" title="Configurações">
          <Settings size={18} strokeWidth={2.2} />
        </button>
      </header>

      {notice && (
        <div className="pv-notice" role="status">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Fechar aviso"><X size={14} /></button>
        </div>
      )}

      <div className="pv-sections">
        <section className={`pv-section pv-recent ${recentInteractions.length === 0 ? 'is-empty' : ''}`} aria-hidden={recentInteractions.length === 0}>
          <div className="pv-section-title">
            <span className="pv-dot" />
            <h2>{t('profile.recent_contacts', 'Contatos Recentes')}</h2>
          </div>
          <div className="horizontal-scroll recent-contacts-horizontal">
            {recentInteractions.length === 0 ? (
              <p className="empty-msg">Nenhum chat recente</p>
            ) : (
              recentInteractions.map(interaction => (
                <div
                  key={interaction.user.id}
                  className="recent-contact-bolinha animate-fade-in"
                  onClick={() => setActiveDirectChat(interaction.user)}
                >
                  <div className="bolinha-wrapper">
                    <div
                      className={`bolinha-avatar ${unreadDirectMessages[interaction.user.id] ? 'unread-pulse' : ''}`}
                      style={{
                        backgroundColor: getUserColor(interaction.user.id),
                        backgroundImage: interaction.user.avatar ? `url(${interaction.user.avatar})` : 'none'
                      } as any}
                    >
                      {!interaction.user.avatar && interaction.user.name[0]}
                      {unreadDirectMessages[interaction.user.id] && <div className="unread-dot" />}
                    </div>
                  </div>
                  <span>{interaction.user.name.split(' ')[0]}</span>
                </div>
              ))
            )}
          </div>
        </section>
        <section className="pv-section">
          <div className="pv-section-title">
            <span className="pv-dot" />
            <h2>{t('rooms.fixed_rooms', 'Salas Fixas')}</h2>
            <div className="pv-actions">
              <button className={`pv-icon-btn ${showFixedList ? 'open' : ''}`} onClick={() => setShowFixedList(v => !v)} title={showFixedList ? 'Ocultar salas fixas' : 'Mostrar salas fixas'}>
                <ChevronRight size={14} strokeWidth={2.5} />
              </button>
              <button className="pv-icon-btn add" onClick={() => { setCreateType('fixed'); setShowCreateModal(true); setNewRoomRadius(10); }} title="Criar sala fixa">
                <Plus size={14} strokeWidth={2.5} />
              </button>
            </div>
          </div>
          <div className={`pv-grid ${showFixedList ? '' : 'collapsed'}`}>
            {nearbyFixedRooms.map(room => {
              const isOwner = room.createdBy === user?.name;
              const count = countOf(room);
              return (
                <div key={room.id} className={`pv-tile ${room.isPending ? 'pending' : ''}`} onClick={() => !room.isPending && handleJoinRoom(room)} role="button">
                  <div className="pv-scene-wrap">
                    <div className="pv-scene fixed">
                      <RoomScene name={room.name} size={64} bare />
                    </div>
                    <span className={`pv-count ${count >= 5 ? 'hot' : ''}`}>{count}{count >= 5 ? ' 🔥' : ''}</span>
                    {room.isVerified ? (
                      <span className="pv-badge ok">VERIFICADA</span>
                    ) : room.isPending ? (
                      <span className="pv-badge pending">PENDENTE</span>
                    ) : (
                      <span className="pv-badge warn">NÃO VERIF.</span>
                    )}
                  </div>
                  <span className="pv-name">{room.name}</span>
                  <span className="pv-owner">{room.createdBy || 'Sistema'}</span>
                  {isOwner && (
                    <div className="pv-owner-actions">
                      {!room.isVerified && !room.isPending && (
                        <button className="pv-link-btn" onClick={(e) => {
                          e.stopPropagation();
                          useEphemeralStore.getState().setVerifyingRoomId(room.id);
                          onViewChange('room-pricing');
                        }}>
                          {t('rooms.verify_now', 'Verificar')}
                        </button>
                      )}
                      <button className="pv-link-btn danger" onClick={(e) => {
                        e.stopPropagation();
                        setRoomToDelete(room.id);
                        setShowDeleteConfirm(true);
                      }}>
                        <Trash2 size={12} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {nearbyFixedRooms.length === 0 && <p className="empty-msg">Nenhuma sala fixa verificada por perto</p>}
          </div>
        </section>

        <section className="pv-section">
          <div className="pv-section-title">
            <span className="pv-dot" />
            <h2>{t('rooms.ephemeral_rooms', 'Salas Efêmeras')}</h2>
            <div className="pv-actions">
              <button className={`pv-icon-btn ${showAdhocList ? 'open' : ''}`} onClick={() => setShowAdhocList(v => !v)} title={showAdhocList ? 'Ocultar salas efêmeras' : 'Mostrar salas efêmeras'}>
                <ChevronRight size={14} strokeWidth={2.5} />
              </button>
              <button className="pv-icon-btn add" onClick={() => { setCreateType('adhoc'); setShowCreateModal(true); setNewRoomRadius(2); }} title="Criar sala efêmera">
                <Plus size={14} strokeWidth={2.5} />
              </button>
            </div>
          </div>
          <div className={`pv-grid ${showAdhocList ? '' : 'collapsed'}`}>
            {nearbyAdhocRooms.map(room => {
              const count = countOf(room);
              return (
                <div key={room.id} className="pv-tile" onClick={() => handleJoinRoom(room)} role="button">
                  <div className="pv-scene-wrap">
                    <div className="pv-scene ephemeral">
                      <RoomScene name={room.name} ephemeral size={64} bare />
                    </div>
                    <span className={`pv-count ${count >= 5 ? 'hot' : ''}`}>{count}{count >= 5 ? ' 🔥' : ''}</span>
                  </div>
                  <span className="pv-name">{room.name}</span>
                  <span className="pv-owner">{room.createdBy || 'Anônimo'}</span>
                </div>
              );
            })}
            {nearbyAdhocRooms.length === 0 && <p className="empty-msg">Nenhuma sala efêmera por perto</p>}
          </div>
        </section>

      </div>

      {showDeleteConfirm && (
        <div className="modal-overlay">
          <div className="create-room-modal-card glass-panel text-center">
            <div className="modal-header">
              <h3 className="danger-text">Excluir Sala?</h3>
            </div>
            <div className="modal-body">
              <p>Esta ação é permanente e todos os dados da sala serão perdidos.</p>
              <div className="modal-btns mt-md">
                <Button variant="secondary" onClick={() => { setShowDeleteConfirm(false); setRoomToDelete(null); }} fluid>
                  Cancelar
                </Button>
                <Button variant="danger" onClick={() => {
                  if (roomToDelete) {
                    useEphemeralStore.getState().deleteRoom(roomToDelete);
                    setShowDeleteConfirm(false);
                    setRoomToDelete(null);
                  }
                }} fluid>
                  Confirmar Exclusão
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showCreateModal && (
        <div className="modal-overlay">
          <div className="create-room-modal-card glass-panel">
            <div className="modal-header">
              <h3>{createType === 'fixed' ? t('rooms.create_fixed', 'Criar Sala Fixa') : t('rooms.create_adhoc', 'Criar Sala Efêmera')}</h3>
              <button className="close-btn" onClick={() => setShowCreateModal(false)}><X size={20}/></button>
            </div>
            <div className="modal-body">
              <div className="input-group">
                <label>{t('rooms.name', 'Nome da Sala')}</label>
                <input
                  className="input-base"
                  placeholder="Ex: Minha Loja ou Café..."
                  autoFocus
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                />
              </div>

              {createType === 'fixed' && (
                <div className="input-group">
                  <div className="label-row">
                    <label>Tempo de vida da sala</label>
                  </div>
                  <div className="radius-options">
                    {DURATION_OPTIONS.map(opt => (
                      <button
                        key={opt.key}
                        type="button"
                        className={`radius-pill ${newRoomDuration === opt.key ? 'active' : ''}`}
                        onClick={() => setNewRoomDuration(opt.key)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <p className="duration-hint">Os valores aparecem na próxima tela, antes do pagamento.</p>
                </div>
              )}

              {createType === 'fixed' && (
                <div className="input-group">
                  <div className="label-row">
                    <label>{t('rooms.radius', 'Raio de Alcance')}</label>
                    <span className="radius-value">{newRoomRadius}m</span>
                  </div>
                  <div className="radius-options">
                    {[10, 20, 30, 40, 50].map(val => (
                      <button
                        key={val}
                        className={`radius-pill ${newRoomRadius === val ? 'active' : ''}`}
                        onClick={() => setNewRoomRadius(val)}
                      >
                        {val}m
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {createType === 'fixed' && (
                <div className="input-group">
                  <label>Tempo de vida da sala</label>
                  <div className="plan-options">
                    {DURATION_OPTIONS.map(d => (
                      <button
                        key={d.key}
                        type="button"
                        className={`plan-option ${newRoomDuration === d.key ? 'active' : ''}`}
                        onClick={() => setNewRoomDuration(d.key)}
                      >
                        <span className="plan-option-label">{d.label}</span>
                      </button>
                    ))}
                  </div>
                  <p className="duration-hint">Os valores de cada tempo aparecem na verificação da sala.</p>
                </div>
              )}

              <Button onClick={handleCreateRoom} fluid>
                {createType === 'fixed' ? t('rooms.create_fixed_btn', 'Criar e Solicitar Verificação') : t('common.confirm')}
              </Button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        .discovery-container { min-height: 100vh; flex-shrink: 0; padding-bottom: 200px; background: var(--pv-bg); font-family: 'Nunito', sans-serif; color: var(--pv-text); }
        .pv-header { position: relative; padding: 12px 20px 40px; background: var(--pv-header); color: #fff; border-radius: 0; }
        .pv-header::after { content: ''; position: absolute; bottom: -20px; left: -10%; right: -10%; height: 40px; background: var(--pv-bg); border-radius: 50% 50% 0 0; }
        .pv-header-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
        .pv-titles h1 { font-family: 'Quicksand', sans-serif; font-size: 22px; font-weight: 700; letter-spacing: -0.3px; margin: 0; }
        .pv-location { display: flex; align-items: center; gap: 4px; font-size: 13px; opacity: .85; margin-top: 4px; }
        .pv-settings-btn { position: absolute; right: 20px; bottom: -16px; z-index: 2; width: 36px; height: 36px; border-radius: 50%; border: 2px solid var(--pv-bg); background: var(--pv-accent); color: #fff; box-shadow: 0 2px 8px rgba(124,92,191,.35); display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; }
        .pv-settings-btn:active { transform: scale(.92); }
        .pv-avatar { width: 70px; height: 70px; flex-shrink: 0; border-radius: 50%; background: rgba(255,255,255,.3) center/cover no-repeat; border: 2px solid rgba(255,255,255,.6); display: flex; align-items: center; justify-content: center; font-family: 'Quicksand', sans-serif; font-weight: 700; font-size: 18px; color: #fff; }

        .pv-sections { padding: 0 16px; display: flex; flex-direction: column; gap: 2px; margin-top: 20px; }
        .pv-section-title { display: flex; align-items: center; gap: 8px; font-family: 'Quicksand', sans-serif; font-size: 15px; font-weight: 700; letter-spacing: 1.2px; text-transform: uppercase; color: var(--pv-sub); margin: 8px 0 4px; }
        .pv-section-title h2 { margin: 0; font-size: 15px; font-weight: 700; letter-spacing: 1.2px; text-transform: uppercase; color: var(--pv-sub); font-family: 'Quicksand', sans-serif; }
        .pv-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--pv-accent); flex-shrink: 0; }
        .pv-actions { margin-left: auto; display: flex; gap: 6px; }
        .pv-icon-btn { width: 24px; height: 24px; border-radius: 50%; border: 2px solid var(--pv-accent); background: transparent; color: var(--pv-accent); display: flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; transition: transform .2s; }
        .pv-icon-btn.open { transform: rotate(90deg); }
        .pv-icon-btn.add { background: var(--pv-accent); color: #fff; }
        .pv-icon-btn:active { transform: scale(.9); }

        .pv-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; transition: opacity .35s ease; }
        .pv-grid.collapsed { display: none; }
        .pv-grid .empty-msg { grid-column: 1 / -1; }
        .pv-tile { display: flex; flex-direction: column; align-items: center; cursor: pointer; position: relative; animation: pvAppear .6s ease-out both; }
        .pv-tile.pending { opacity: .6; cursor: default; }
        .pv-tile:active .pv-scene { transform: scale(.95); }
        @keyframes pvAppear { 0% { opacity: 0; transform: scale(.5) translateY(20px); filter: blur(8px); } 60% { opacity: 1; transform: scale(1.05) translateY(-3px); filter: blur(0); } 100% { opacity: 1; transform: none; filter: none; } }
        .pv-scene-wrap { position: relative; width: 100px; height: 100px; }
        .pv-scene { width: 100px; height: 100px; border-radius: 24px; background: var(--pv-card); display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 20px rgba(124,92,191,.12); transition: transform .3s, box-shadow .3s; position: relative; }
        .pv-scene.fixed { border: 2px solid var(--pv-accent-light); }
        .pv-scene.ephemeral { border: 2px dashed var(--pv-ephem-border); }
        .pv-scene.ephemeral::before { content: ''; position: absolute; inset: -4px; border-radius: 28px; background: radial-gradient(circle, rgba(155,125,212,.15) 0%, transparent 70%); animation: pvEther 3s ease-in-out infinite; pointer-events: none; }
        @keyframes pvEther { 0%,100% { opacity: .4; } 50% { opacity: .9; } }
        .pv-count { position: absolute; top: -4px; right: -4px; background: var(--pv-accent); color: #fff; font-size: 10px; font-weight: 800; padding: 2px 7px; border-radius: 10px; z-index: 2; font-family: 'Nunito', sans-serif; }
        .pv-count.hot { background: #ff6b4a; }
        .pv-badge { position: absolute; bottom: -8px; left: 50%; transform: translateX(-50%); font-size: 8px; font-weight: 800; color: #fff; padding: 2px 7px; border-radius: 6px; white-space: nowrap; letter-spacing: .3px; z-index: 2; }
        .pv-badge.ok { background: #4caf50; }
        .pv-badge.warn { background: #e67e22; }
        .pv-badge.pending { background: #2196f3; }
        .pv-name { margin-top: 10px; font-family: 'Quicksand', sans-serif; font-size: 12px; font-weight: 700; color: var(--pv-text); max-width: 100px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: center; }
        .pv-owner { font-size: 10px; color: var(--pv-sub); margin-top: 1px; max-width: 100px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .pv-owner-actions { display: flex; gap: 6px; margin-top: 4px; align-items: center; }
        .pv-link-btn { background: var(--pv-accent-light); color: var(--pv-accent); border: none; border-radius: 10px; padding: 2px 8px; font-size: 10px; font-weight: 700; cursor: pointer; display: flex; align-items: center; }
        .pv-link-btn.danger { background: rgba(255,126,103,.15); color: #ff7e67; }

        .bolinha-wrapper { padding: 3px; border: 2px solid var(--primary-color); border-radius: 50%; display: flex; align-items: center; justify-content: center; background: white; box-shadow: 0 5px 15px rgba(138, 136, 251, 0.2); }
        .bolinha-avatar { width: 50px; height: 50px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 800; color: white; background-size: cover; background-position: center; position: relative; }
        .unread-dot { position: absolute; top: -2px; right: -2px; width: 14px; height: 14px; background: #FF476F; border: 2px solid white; border-radius: 50%; box-shadow: 0 0 10px rgba(255, 71, 111, 0.5); z-index: 10; }
        .unread-pulse { animation: unreadPulseAnimate 1.5s infinite; }
        @keyframes unreadPulseAnimate {
          0% { box-shadow: 0 0 0 0 rgba(255, 71, 111, 0.4); }
          70% { box-shadow: 0 0 0 10px rgba(255, 71, 111, 0); }
          100% { box-shadow: 0 0 0 0 rgba(255, 71, 111, 0); }
        }
        .pv-recent { transition: opacity .35s ease, visibility .35s, max-height .35s ease; max-height: 300px; overflow: hidden; }
        .pv-recent.is-empty { opacity: 0; visibility: hidden; max-height: 0; pointer-events: none; }
        .recent-contacts-horizontal { display: flex; gap: 12px; overflow-x: auto; padding: 5px 0 15px; }
        .recent-contact-bolinha { display: flex; flex-direction: column; align-items: center; gap: 8px; min-width: 85px; cursor: pointer; transition: transform 0.2s; }
        .recent-contact-bolinha:active { transform: scale(0.9); }
        .recent-contact-bolinha span { font-size: 0.7rem; font-weight: 700; color: var(--pv-sub); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

        .empty-msg { font-size: 0.8rem; color: var(--pv-sub); text-align: center; padding: 10px; width: 100%; border: 1px dashed var(--pv-accent-light); border-radius: 15px; }

        .modal-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.4); backdrop-filter: blur(8px); z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 20px; }
        .create-room-modal-card { width: 100%; max-width: 360px; background: white; color: #2d1b4e; border-radius: 32px; padding: 35px 30px 30px; box-shadow: 0 25px 50px rgba(0,0,0,0.2); position: relative; }
        .close-btn { position: absolute; top: 20px; right: 20px; background: rgba(0,0,0,0.05); border: none; color: #999; cursor: pointer; width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; }
        .modal-header { margin-bottom: 25px; padding-right: 30px; }
        .modal-header h3 { margin: 0; font-size: 1.3rem; color: var(--primary-dark); font-weight: 800; line-height: 1.2; }
        .modal-body { display: flex; flex-direction: column; gap: 20px; }
        .danger-text { color: #ff7e67; }
        .input-group { display: flex; flex-direction: column; gap: 8px; }
        .input-group label { font-size: 0.85rem; font-weight: 700; color: #666; margin-left: 4px; }
        .label-row { display: flex; justify-content: space-between; align-items: center; }
        .radius-value { font-size: 0.85rem; font-weight: 800; color: var(--primary-color); }
        .radius-options { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 5px; }
        .radius-pill { flex: 1; min-width: 60px; padding: 10px; border-radius: 12px; border: 2px solid #eee; background: white; font-size: 0.85rem; font-weight: 700; color: #666; cursor: pointer; transition: all 0.2s; }
        .radius-pill.active { border-color: var(--primary-color); background: var(--primary-light); color: var(--primary-dark); }
        .plan-options { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
        .plan-option { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 10px 12px; border-radius: 14px; border: 2px solid #eee; background: white; cursor: pointer; text-align: left; font-family: 'Nunito', sans-serif; color: #2d1b4e; transition: all .2s; }
        .plan-option:last-child:nth-child(odd) { grid-column: 1 / -1; }
        .plan-option.active { border-color: #7c5cbf; background: #f0e9fb; }
        .plan-option-label { font-size: .8rem; font-weight: 800; }
        .plan-option-price { font-size: .75rem; font-weight: 700; color: #7c5cbf; }
        .plan-option-price s { color: #9a8fb0; font-weight: 600; margin-right: 2px; }
        .plan-promo-note { margin: 0; font-size: .72rem; font-weight: 700; color: #b0561c; text-align: center; }
        .duration-hint { margin: 0; font-size: 0.75rem; color: #888; }
        .pv-notice { margin: 0 16px 0; display: flex; align-items: center; justify-content: space-between; gap: 10px; background: var(--pv-accent-light); color: var(--pv-text); border-radius: 14px; padding: 10px 12px; font-size: 13px; font-weight: 600; }
        .pv-notice button { background: none; border: none; color: var(--pv-text); cursor: pointer; padding: 2px; display: flex; }
      `}</style>
    </div>
  );
};
