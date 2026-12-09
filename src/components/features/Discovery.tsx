import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useEphemeralStore, getUserColor } from '../../hooks/useEphemeralStore';
import { Button, Card } from '../base/Base';
import { MapPin, Clock, Plus, X, ChevronRight, ShieldCheck, Zap, User, MessageCircle, Trash2, Users } from 'lucide-react';
import { DirectChat } from './DirectChat';
import { RoomScene } from '../base/RoomScene';

interface DiscoveryProps {
  onViewChange: (view: 'chat' | 'settings') => void;
}

export const Discovery: React.FC<DiscoveryProps> = ({ onViewChange }) => {
  const { t } = useTranslation();
  const { rooms, setActiveRoom, addRoom, recentInteractions, pruneRecentInteractions, setLocation, location, user, activeDirectChat, setActiveDirectChat, unreadDirectMessages } = useEphemeralStore();
  const [showCreateModal, setShowCreateModal] = React.useState(false);
  const [createType, setCreateType] = React.useState<'fixed' | 'adhoc'>('adhoc');
  const [newRoomName, setNewRoomName] = React.useState('');
  const [newRoomRadius, setNewRoomRadius] = React.useState(10);
  const [locationError, setLocationError] = React.useState<string | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = React.useState(false);
  const [showFixedList, setShowFixedList] = React.useState(true);
  const [showAdhocList, setShowAdhocList] = React.useState(true);
  const [roomToDelete, setRoomToDelete] = React.useState<string | null>(null);

  const requestLocation = React.useCallback(() => {
    if (!('geolocation' in navigator)) {
      setLocationError("Não suportada pelo navegador");
      return;
    }

    setLocationError('Obtendo sensor GPS do aparelho...');

    // Último recurso: IP (Se o GPS do celular falhar criticamente)
    const getNetworkIP = (motivo: string) => {
      setLocationError(`${motivo} - Tentando Rastreador de Rede...`);
      fetch('https://get.geojs.io/v1/ip/geo.json')
        .then(res => res.ok ? res.json() : null)
        .then(data => {
          if (data && data.latitude) {
            setLocation({ lat: parseFloat(data.latitude), lng: parseFloat(data.longitude) });
            setLocationError(null); // Sucesso! Limpa o erro para a tela exibir as coordenadas.
          } else throw new Error("No IP");
        })
        .catch(() => {
          fetch('https://ipapi.co/json/').then(r => r.json()).then(d => {
            if (d.latitude) {
               setLocation({ lat: parseFloat(d.latitude), lng: parseFloat(d.longitude) });
               setLocationError(null); // Limpa do modo de erro
            } else throw new Error();
          }).catch(() => {
            setLocationError(`GPS Inativo: ${motivo}`);
            if (!location) setLocation({ lat: -23.5505, lng: -46.6333 }); // Zero break UI
          });
        });
    };
    
    // Segunda tentativa: Usar antenas WiFi locais no O.S
    const getLowAccuracy = () => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });
          setLocationError(null);
        },
        (err) => {
          console.error("GPS Baixa Precisão falhou:", err.code, err.message);
          let errorMsg = err.code === 3 ? "Tempo Esgotado" : err.message;
          getNetworkIP(errorMsg);
        },
        { enableHighAccuracy: false, timeout: 25000, maximumAge: 300000 } // 5 minutos de cache
      );
    };

    // Primeira tentativa = Hardware GPS direto
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setLocationError(null);
      },
      (err) => {
        console.error("GPS Alta Precisão falhou:", err.code, err.message);
        if (err.code === 1) {
          getNetworkIP("Permissão Negada");
        } else {
          getLowAccuracy(); // Timeout ou falha > recua para Low Accuracy
        }
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 } // 1 minuto cache no alto
    );
  }, [setLocation]);

  useEffect(() => {
    requestLocation();
  }, [requestLocation]);

  useEffect(() => {
    const interval = setInterval(pruneRecentInteractions, 60000);
    return () => clearInterval(interval);
  }, [pruneRecentInteractions]);

  // Calcula a distância em KM usando a fórmula de Haversine
  const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
    const R = 6371; // Raio da terra em km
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

  // Filtra salas que estão num raio de 100m (0.1km) - REVERTIDO PARA IMPLEMENTAÇÃO ORIGINAL
  const nearbyAdhocRooms = rooms.filter(r => {
    if (r.type !== 'adhoc') return false;
    if (!location || !r.lat || !r.lng) return true;
    const dist = calculateDistance(location.lat, location.lng, r.lat, r.lng);
    return dist <= 0.1; // 100 metros (0.1 km)
  });

  const nearbyFixedRooms = rooms.filter(r => {
    if (r.type !== 'fixed') return false;
    if (!location || !r.lat || !r.lng) return true;
    const dist = calculateDistance(location.lat, location.lng, r.lat, r.lng);
    const radiusLimit = (r.radius || 50) / 1000; // Default 50m se não definido
    const isOwner = r.createdBy === user?.name;
    const isWithinRange = dist <= radiusLimit;
    
    // Sala fixa visível para todos se estiver verificada e no raio, ou apenas para o dono se no raio
    return isWithinRange && (r.isVerified || isOwner);
  });

  if (activeDirectChat) {
    return <DirectChat onBack={() => setActiveDirectChat(null)} />;
  }

  return (
    <div className="discovery-container">
      <header className="discovery-header">
        <div className="header-top">
          <div className="header-titles">
          <h1>ePhemeral - {t('rooms.discovery')}</h1>
        <div className="location-badge" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {locationError && locationError.includes('Obtendo') ? (
             <MapPin size={15} className="icon-pulse-green" />
          ) : (
             <MapPin size={15} style={{ opacity: 0.7 }} />
          )}

          {locationError ? (
            locationError.includes('Obtendo') ? (
              <span className="loc-status info-status">
                {locationError.replace('Obtendo ', '')}
              </span>
            ) : (
              <span onClick={requestLocation} className="loc-status error-status clickable" title="Tentar Novamente">
                {locationError.replace('GPS: ', '')} <span className="retry-btn">↺</span>
              </span>
            )
          ) : (
            <span className="loc-status success-status-pill">
              {location 
                ? `${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}` 
                : 'Sincronizando...'}
            </span>
          )}
        </div>
          </div>
          <div className="user-avatar" style={{ backgroundImage: user?.avatar ? `url(${user.avatar})` : 'none' } as any}>
            {!user?.avatar && (user?.name?.[0] ?? '?')}
          </div>
        </div>
        <div className="header-stats">
          <div><strong>{nearbyFixedRooms.length}</strong><span>salas fixas</span></div>
          <div><strong>{nearbyAdhocRooms.length}</strong><span>efêmeras</span></div>
          <div><strong>{recentInteractions.length}</strong><span>contatos</span></div>
        </div>
      </header>

      <div className="sections-wrapper">
        <section className="discovery-section">
          <div className="section-title">
            <div className="title-left">
              <ShieldCheck size={20} className="icon-fixed" />
              <h2>{t('rooms.fixed_rooms', 'Salas Fixas')}</h2>
            </div>
            <div className="section-actions">
              <button className={`section-toggle-btn ${showFixedList ? 'open' : ''}`} onClick={() => setShowFixedList(v => !v)} title={showFixedList ? 'Ocultar salas fixas' : 'Mostrar salas fixas'}>
                <ChevronRight size={14} strokeWidth={2.5} />
              </button>
              <button className="create-inline-btn fixed" onClick={() => { setCreateType('fixed'); setShowCreateModal(true); setNewRoomRadius(10); }}>
                <Plus size={14} strokeWidth={2.5} />
              </button>
            </div>
          </div>
          <div className={`horizontal-scroll ${showFixedList ? '' : 'collapsed'}`}>
            {nearbyFixedRooms.map(room => (
              <Card key={room.id} className={`room-card fixed-type ${room.isPending ? 'pending' : ''}`} onClick={() => !room.isPending && handleJoinRoom(room)}>
                <div className="card-top">
                  {room.isVerified ? (
                    <><ShieldCheck size={14} className="verified-icon" /> <span>{t('common.verified', 'Verificada')}</span></>
                  ) : room.isPending ? (
                    <><Clock size={14} className="pending-icon" /> <span>{t('common.pending', 'Pendente')}</span></>
                  ) : (
                    <><ShieldCheck size={14} className="unverified-icon" /> <span className="unverified-text">{t('common.unverified', 'Não Verificada')}</span></>
                  )}
                </div>
                <RoomScene name={room.name} size={44} />
                <h3>{room.name}</h3>
                <div className="room-details">
                   <div className="room-stats">
                      <div className="creator-tag">
                        <User size={10} />
                        <span>{room.createdBy || 'Sistema'}</span>
                      </div>
                      <div className="participant-count">
                        <Users size={10} />
                        <span>{room.participantCount ?? room.participants?.length ?? 0}</span>
                      </div>
                   </div>
                   {room.createdBy === user?.name && (
                     <div className="owner-actions">
                       {!room.isVerified && !room.isPending && (
                         <button className="verify-btn-inline" onClick={(e) => { 
                           e.stopPropagation(); 
                           useEphemeralStore.getState().setVerifyingRoomId(room.id);
                           onViewChange('room-verification' as any);
                         }}>
                           {t('rooms.verify_now', 'Verificar')}
                         </button>
                       )}
                       <button className="delete-room-btn" onClick={(e) => { 
                         e.stopPropagation(); 
                         setRoomToDelete(room.id);
                         setShowDeleteConfirm(true);
                       }}>
                         <Trash2 size={14} />
                       </button>
                     </div>
                   )}
                </div>
              </Card>
            ))}
            {nearbyFixedRooms.length === 0 && <p className="empty-msg">Nenhuma sala fixa verificada por perto</p>}
          </div>
        </section>

        <section className="discovery-section">
          <div className="section-title">
            <div className="title-left">
              <Zap size={20} className="icon-adhoc" />
              <h2>{t('rooms.ephemeral_rooms', 'Salas Efêmeras')}</h2>
            </div>
            <div className="section-actions">
              <button className={`section-toggle-btn ${showAdhocList ? 'open' : ''}`} onClick={() => setShowAdhocList(v => !v)} title={showAdhocList ? 'Ocultar salas efêmeras' : 'Mostrar salas efêmeras'}>
                <ChevronRight size={14} strokeWidth={2.5} />
              </button>
              <button className="create-inline-btn adhoc" onClick={() => { setCreateType('adhoc'); setShowCreateModal(true); setNewRoomRadius(2); }}>
                <Plus size={14} strokeWidth={2.5} />
              </button>
            </div>
          </div>
          <div className={`horizontal-scroll ${showAdhocList ? '' : 'collapsed'}`}>
            {nearbyAdhocRooms.map(room => (
              <Card key={room.id} className="room-card adhoc-type-v2" onClick={() => handleJoinRoom(room)}>
                <RoomScene name={room.name} ephemeral size={52} />
                <h3>{room.name}</h3>
                <div className="room-footer-stats">
                  <div className="creator-tag">
                    <User size={10} />
                    <span>{room.createdBy || 'Anônimo'}</span>
                  </div>
                  <div className="participant-count">
                    <Users size={10} />
                    <span>{room.participantCount ?? room.participants?.length ?? 0}</span>
                  </div>
                </div>
              </Card>
            ))}
            {nearbyAdhocRooms.length === 0 && <p className="empty-msg">Nenhuma sala efêmera por perto</p>}
          </div>
        </section>

        <section className="discovery-section">
          <div className="section-title">
            <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <MessageCircle size={20} className="icon-contacts" />
              {t('profile.recent_contacts', 'Contatos Recentes')}
            </h2>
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

              <Button onClick={handleCreateRoom} fluid>
                {createType === 'fixed' ? t('rooms.create_fixed_btn', 'Criar e Solicitar Verificação') : t('common.confirm')}
              </Button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        .discovery-container { padding-bottom: 110px; background-color: var(--bg-grey); min-height: 100vh; font-family: 'Inter', sans-serif; }
        .discovery-header { position: relative; padding: 16px 20px 40px; margin-bottom: 48px; background: linear-gradient(135deg, var(--primary-color) 0%, var(--primary-dark) 100%); border-bottom-left-radius: 40px; border-bottom-right-radius: 40px; box-shadow: 0 10px 30px rgba(97, 94, 240, 0.25); }
        .header-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
        .discovery-header .loc-status { color: #FFFFFF; font-weight: 600; }
        .discovery-header .success-status-pill, .discovery-header .error-status, .discovery-header .info-status { color: #FFFFFF; background: transparent; }
        .discovery-header .location-badge svg { color: #FFFFFF; }
        .header-titles { min-width: 0; display: flex; flex-direction: column; gap: 8px; }
        .discovery-header h1 { font-size: 1.35rem; color: #FFFFFF; font-weight: 800; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .location-badge { display: inline-flex; align-items: center; gap: 6px; align-self: flex-start; color: #FFFFFF; background: rgba(255, 255, 255, 0.2); padding: 6px 12px; border-radius: 999px; font-size: 0.75rem; font-weight: 600; }
        .user-avatar { width: 76px; height: 76px; flex-shrink: 0; margin-top: -4px; margin-right: 10px; border-radius: 50%; border: 4px solid rgba(255, 255, 255, 0.95); background: #FFFFFF; color: var(--primary-dark); font-weight: 800; font-size: 1.6rem; display: flex; align-items: center; justify-content: center; background-size: cover; background-position: center; box-shadow: 0 6px 16px rgba(0, 0, 0, 0.18); }
        .header-stats { position: absolute; left: 20px; right: 20px; bottom: -34px; display: flex; background: #FFFFFF; border-radius: 24px; padding: 8px 0; box-shadow: 0 10px 30px rgba(97, 94, 240, 0.18); }
        .header-stats > div { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 2px; border-right: 1px solid #F0F0F5; }
        .header-stats > div:last-child { border-right: none; }
        .header-stats strong { font-size: 1.1rem; font-weight: 800; color: var(--primary-dark); }
        .header-stats span { font-size: 0.7rem; color: var(--text-secondary); }
        
        .sections-wrapper { padding: 0 20px; display: flex; flex-direction: column; gap: 20px; }
        .discovery-section { display: flex; flex-direction: column; }
        
        .section-title { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
        .title-left { display: flex; align-items: center; gap: 8px; }
        .section-title h2 { font-size: 1rem; color: var(--primary-dark); font-weight: 700; margin: 0; opacity: 0.8; }
        
        .create-inline-btn { width: 24px; height: 24px; border-radius: 50%; background: var(--primary-color); border: 2px solid var(--primary-color); padding: 0; cursor: pointer; display: flex; align-items: center; justify-content: center; box-shadow: 0 2px 8px rgba(138,136,251,0.25); transition: transform 0.2s; }
        .icon-fixed, .icon-adhoc, .icon-contacts { color: var(--primary-color); background: none; }
        .create-inline-btn:active { transform: scale(0.9); }
        .section-actions { display: flex; align-items: center; gap: 8px; }
        .section-toggle-btn { width: 24px; height: 24px; border-radius: 50%; background: rgba(255,255,255,0.6); border: 2px solid var(--primary-color); padding: 0; cursor: pointer; display: flex; align-items: center; justify-content: center; color: var(--primary-color); transition: transform 0.2s; }
        .section-toggle-btn.open { transform: rotate(90deg); }
        .section-toggle-btn:active { transform: scale(0.9); }
        .horizontal-scroll { transition: opacity 0.35s ease, max-height 0.35s ease; max-height: 400px; }
        .horizontal-scroll.collapsed { opacity: 0; max-height: 0; overflow: hidden; pointer-events: none; }
        .create-inline-btn.fixed { color: #FFFFFF; }
        .create-inline-btn.adhoc { color: #FFFFFF; }
        
        .horizontal-scroll { display: flex; gap: 12px; overflow-x: auto; padding: 5px 0 15px; scrollbar-width: auto; }
        .horizontal-scroll::-webkit-scrollbar { height: 6px; display: block; }
        .horizontal-scroll::-webkit-scrollbar-track { background: transparent; }
        .horizontal-scroll::-webkit-scrollbar-thumb { background: rgba(0,0,0,0.1); border-radius: 10px; }
        
        .room-card { min-width: 140px; padding: 15px; border-radius: 24px; cursor: pointer; text-align: center; border: 1px solid rgba(0,0,0,0.03); transition: all 0.3s; background: white; position: relative; overflow: hidden; }
        .room-card:active { transform: scale(0.95); }
        .room-card h3 { font-size: 0.9rem; margin: 8px 0 4px; font-weight: 700; color: #333; }
        
        .creator-tag { display: flex; align-items: center; justify-content: center; gap: 4px; font-size: 0.6rem; color: var(--text-secondary); }
        .room-stats, .room-footer-stats { display: flex; align-items: center; justify-content: center; gap: 10px; margin-bottom: 5px; }
        .participant-count { display: flex; align-items: center; gap: 3px; font-size: 0.65rem; color: var(--primary-color); font-weight: 700; background: rgba(138, 136, 251, 0.1); padding: 2px 6px; border-radius: 8px; }
        .room-details { display: flex; flex-direction: column; align-items: center; gap: 8px; }

        .fixed-type { border: none; background: linear-gradient(135deg, var(--primary-color) 0%, var(--primary-dark) 100%); box-shadow: 0 10px 25px rgba(97, 94, 240, 0.25); color: #FFFFFF; }
        .fixed-type h3, .fixed-type p, .fixed-type span, .fixed-type small { color: #FFFFFF; }
        .fixed-type.pending { opacity: 0.7; cursor: default; }
        .card-top { display: flex; align-items: center; justify-content: center; gap: 4px; font-size: 0.65rem; color: #4CAF50; font-weight: 800; text-transform: uppercase; margin-bottom: 5px; }
        .card-top .unverified-icon { color: #FFA000; }
        .card-top .unverified-text { color: #FFA000; }
        .card-top .pending-icon { color: #2196F3; }
        .fixed-type .card-top { align-self: center; background: rgba(255,255,255,0.22); border-radius: 999px; padding: 4px 10px; }
        .fixed-type .card-top span, .fixed-type .card-top .unverified-text { color: #FFFFFF; }
        .fixed-type .card-top .verified-icon { color: #4CAF50; }
        .fixed-type .card-top .unverified-icon { color: #FFA000; }
        .fixed-type .card-top .pending-icon { color: #2196F3; }
        .fixed-type .creator-tag, .fixed-type .participant-count { background: rgba(255,255,255,0.22); border-radius: 999px; padding: 3px 8px; color: #FFFFFF; }
        .fixed-type .creator-tag span, .fixed-type .participant-count span, .fixed-type .creator-tag svg, .fixed-type .participant-count svg { color: #FFFFFF; }
        .room-card.fixed-type { width: 160px; height: 196px; min-width: 160px; flex-shrink: 0; box-sizing: border-box; display: grid; grid-template-rows: 26px 68px 24px 26px 34px; row-gap: 3px; align-content: start; justify-items: center; padding: 14px 10px 6px; overflow: hidden; }
        .room-card.fixed-type h3 { margin: 0; line-height: 24px; height: 24px; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 0.85rem; }
        .fixed-type .room-details { display: contents; }
        .fixed-type .room-details > * { width: 100%; display: flex; justify-content: center; align-items: center; }
        .fixed-type .card-top { height: 26px; }
        
        
        .verify-btn-inline { background: var(--primary-light); color: var(--primary-dark); border: none; padding: 4px 10px; border-radius: 12px; font-size: 0.6rem; font-weight: 700; cursor: pointer; transition: all 0.2s; }
        .verify-btn-inline:hover { background: var(--primary-color); color: white; }
        
        .owner-actions { display: flex; align-items: center; gap: 8px; }
        .delete-room-btn { background: rgba(255, 126, 103, 0.1); color: #FF7E67; border: none; padding: 4px; border-radius: 8px; cursor: pointer; transition: all 0.2s; display: flex; align-items: center; justify-content: center; }
        .delete-room-btn:hover { background: #FF7E67; color: white; }

        .adhoc-type-v2 {
          border: none;
          padding-top: 12px;
          background: linear-gradient(135deg, #ffffff 0%, #f3f2ff 100%);
          box-shadow: 0 10px 25px rgba(138, 136, 251, 0.12);
          border-bottom: 4px solid var(--primary-color);
        }
        .adhoc-timer-centered { margin: 0 auto 8px; color: var(--primary-color); display: flex; align-items: center; justify-content: center; background: rgba(138, 136, 251, 0.1); width: 28px; height: 28px; border-radius: 50%; }

        .bolinha-wrapper { padding: 3px; border: 2px solid var(--primary-color); border-radius: 50%; display: flex; align-items: center; justify-content: center; background: white; box-shadow: 0 5px 15px rgba(138, 136, 251, 0.2); }
        .bolinha-avatar { width: 50px; height: 50px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 800; color: white; background-size: cover; background-position: center; position: relative; }
        .unread-dot { position: absolute; top: -2px; right: -2px; width: 14px; height: 14px; background: #FF476F; border: 2px solid white; border-radius: 50%; box-shadow: 0 0 10px rgba(255, 71, 111, 0.5); z-index: 10; }
        .unread-pulse { animation: unreadPulseAnimate 1.5s infinite; }
        @keyframes unreadPulseAnimate {
          0% { box-shadow: 0 0 0 0 rgba(255, 71, 111, 0.4); }
          70% { box-shadow: 0 0 0 10px rgba(255, 71, 111, 0); }
          100% { box-shadow: 0 0 0 0 rgba(255, 71, 111, 0); }
        }
        .recent-contact-bolinha { display: flex; flex-direction: column; align-items: center; gap: 8px; min-width: 65px; cursor: pointer; transition: transform 0.2s; }
        .recent-contact-bolinha:active { transform: scale(0.9); }
        .recent-contact-bolinha span { font-size: 0.7rem; font-weight: 700; color: #555; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

        .empty-msg { font-size: 0.8rem; color: #999; text-align: center; padding: 10px; width: 100%; border: 1px dashed #ccc; border-radius: 15px; }

        .modal-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.4); backdrop-filter: blur(8px); z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 20px; }
        .create-room-modal-card { width: 100%; max-width: 360px; background: white; border-radius: 32px; padding: 35px 30px 30px; box-shadow: 0 25px 50px rgba(0,0,0,0.2); position: relative; }
        .close-btn { position: absolute; top: 20px; right: 20px; background: rgba(0,0,0,0.05); border: none; color: #999; cursor: pointer; width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; transition: background 0.2s; }
        .close-btn:hover { background: rgba(0,0,0,0.1); color: var(--primary-dark); }
        .modal-header { margin-bottom: 25px; padding-right: 30px; }
        .modal-header h3 { margin: 0; font-size: 1.3rem; color: var(--primary-dark); font-weight: 800; line-height: 1.2; }
        .modal-body { display: flex; flex-direction: column; gap: 20px; }

        .input-group { display: flex; flex-direction: column; gap: 8px; }
        .input-group label { font-size: 0.85rem; font-weight: 700; color: #666; margin-left: 4px; }
        .label-row { display: flex; justify-content: space-between; align-items: center; }
        .radius-value { font-size: 0.85rem; font-weight: 800; color: var(--primary-color); }
        
        .radius-options { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 5px; }
        .radius-pill { 
          flex: 1; min-width: 60px; padding: 10px; border-radius: 12px; border: 2px solid #eee; 
          background: white; font-size: 0.85rem; font-weight: 700; color: #666; cursor: pointer; 
          transition: all 0.2s; 
        }
        .radius-pill.active { border-color: var(--primary-color); background: var(--primary-light); color: var(--primary-dark); }
      `}</style>
    </div>
  );
};
