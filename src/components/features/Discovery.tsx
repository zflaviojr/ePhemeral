import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useEphemeralStore, getUserColor } from '../../hooks/useEphemeralStore';
import { Button, Card } from '../base/Base';
import { MapPin, Clock, PlusCircle, X, ChevronRight, ShieldCheck, Zap, User } from 'lucide-react';

interface DiscoveryProps {
  onViewChange: (view: 'chat' | 'settings') => void;
}

export const Discovery: React.FC<DiscoveryProps> = ({ onViewChange }) => {
  const { t } = useTranslation();
  const { rooms, setActiveRoom, addRoom, recentInteractions, pruneRecentInteractions, setLocation, location, user } = useEphemeralStore();
  const [showCreateModal, setShowCreateModal] = React.useState(false);
  const [newRoomName, setNewRoomName] = React.useState('');
  const [locationError, setLocationError] = React.useState<string | null>(null);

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
        type: 'adhoc',
        distance: 0,
        expiresAt: Date.now() + 3600000,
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
    if (!location || !r.lat || !r.lng) return true; // Se a sala ou user não tiver localização, mostra por padrão (fallback)
    const dist = calculateDistance(location.lat, location.lng, r.lat, r.lng);
    return dist <= 0.1; // 100 metros
  });

  return (
    <div className="discovery-container">
      <header className="discovery-header glass-panel rounded-header">
        <div className="header-top">
          <h1>ePhemeral - {t('rooms.discovery')}</h1>
          <button className="add-room-btn" onClick={() => setShowCreateModal(true)}>
             <PlusCircle size={28} />
          </button>
        </div>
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
      </header>

      <div className="sections-wrapper">
        <section className="discovery-section">
          <div className="section-title">
            <Zap size={16} className="icon-fixed" />
            <h2>{t('rooms.fixed_rooms', 'Salas Fixas')}</h2>
          </div>
          <div className="horizontal-scroll">
            {rooms.filter(r => r.type === 'fixed').map(room => (
              <Card key={room.id} className="room-card fixed-type" onClick={() => handleJoinRoom(room)}>
                <div className="card-top">
                  <ShieldCheck size={14} className="verified-icon" />
                  <span>Verified</span>
                </div>
                <h3>{room.name}</h3>
                <div className="creator-tag">
                   <User size={10} />
                   <span>{room.createdBy || 'Sistema'}</span>
                </div>
              </Card>
            ))}
          </div>
        </section>

        <section className="discovery-section">
          <div className="section-title">
            <Clock size={16} className="icon-adhoc" />
            <h2>{t('rooms.ephemeral_rooms', 'Salas Efêmeras')}</h2>
          </div>
          <div className="horizontal-scroll">
            {nearbyAdhocRooms.map(room => (
              <Card key={room.id} className="room-card adhoc-type" onClick={() => handleJoinRoom(room)}>
                <div className="adhoc-icon">T</div>
                <h3>{room.name}</h3>
                <div className="creator-tag">
                   <User size={10} />
                   <span>{room.createdBy || 'Anônimo'}</span>
                </div>
                <div className="timer-info">
                   <Clock size={12} />
                   <span>Expira logo</span>
                </div>
              </Card>
            ))}
            {nearbyAdhocRooms.length === 0 && <p className="empty-msg">Nenhuma sala ativa no seu raio de 100m</p>}
          </div>
        </section>

        <section className="discovery-section">
          <div className="section-title">
            <h2>{t('profile.recent_contacts', 'Contatos Recentes')}</h2>
          </div>
          <div className="interactions-list">
            {recentInteractions.length === 0 ? (
              <p className="empty-msg">Nenhum contato recente</p>
            ) : (
              recentInteractions.map(interaction => (
                <Card key={interaction.user.id} className="contact-item">
                  <div className="contact-avatar-wrapper">
                    <div 
                      className="contact-avatar"
                      style={{ 
                        backgroundColor: getUserColor(interaction.user.id),
                        backgroundImage: interaction.user.avatar ? `url(${interaction.user.avatar})` : 'none'
                      } as any}
                    >
                      {!interaction.user.avatar && interaction.user.name[0]}
                    </div>
                  </div>
                  <div className="contact-info">
                    <h4>{interaction.user.name}</h4>
                    <span>Online</span>
                  </div>
                  <ChevronRight size={18} color="#ccc" />
                </Card>
              ))
            )}
          </div>
        </section>
      </div>

      {showCreateModal && (
        <div className="modal-overlay">
          <div className="create-room-modal-card glass-panel">
            <div className="modal-header">
              <h3>{t('rooms.create_adhoc')}</h3>
              <button className="close-btn" onClick={() => setShowCreateModal(false)}><X size={20}/></button>
            </div>
            <div className="modal-body">
              <input 
                className="input-base"
                placeholder="Nome da sala"
                autoFocus
                value={newRoomName}
                onChange={(e) => setNewRoomName(e.target.value)}
                onKeyPress={(e) => e.key === 'Enter' && handleCreateRoom()}
              />
              <Button onClick={handleCreateRoom} fluid>{t('common.confirm')}</Button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        .discovery-container { padding-bottom: 110px; background-color: var(--bg-grey); min-height: 100vh; font-family: 'Inter', sans-serif; }
        .discovery-header { padding: 20px; margin-bottom: 15px; }
        .rounded-header { border-bottom-left-radius: 40px; border-bottom-right-radius: 40px; box-shadow: 0 10px 30px rgba(0,0,0,0.05); }
        .header-top { display: flex; justify-content: space-between; align-items: center; }
        .discovery-header h1 { font-size: 1.4rem; color: var(--primary-dark); font-weight: 800; margin: 0; }
        .location-badge { display: flex; align-items: center; gap: 4px; color: var(--text-secondary); font-size: 0.8rem; margin-top: 6px; font-weight: 500; }
        
        .sections-wrapper { padding: 0 20px; display: flex; flex-direction: column; gap: 20px; }
        .discovery-section { display: flex; flex-direction: column; }
        
        .section-title { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
        .section-title h2 { font-size: 1rem; color: var(--primary-dark); font-weight: 700; margin: 0; opacity: 0.8; }
        
        /* Room Cards */
        .horizontal-scroll { display: flex; gap: 12px; overflow-x: auto; padding: 5px 0 15px; scrollbar-width: none; }
        .horizontal-scroll::-webkit-scrollbar { display: none; }
        
        .room-card { min-width: 140px; padding: 15px; border-radius: 24px; cursor: pointer; text-align: center; border: 1px solid rgba(0,0,0,0.03); transition: all 0.3s; background: white; position: relative; }
        .room-card:active { transform: scale(0.95); }
        .room-card h3 { font-size: 0.9rem; margin: 10px 0 2px; font-weight: 700; color: #333; }
        
        .creator-tag { display: flex; align-items: center; justify-content: center; gap: 4px; font-size: 0.6rem; color: var(--text-secondary); margin-bottom: 8px; }

        .fixed-type { border-top: 5px solid var(--primary-color); box-shadow: 0 15px 35px rgba(138, 136, 251, 0.1); }
        .card-top { display: flex; align-items: center; justify-content: center; gap: 4px; font-size: 0.65rem; color: #4CAF50; font-weight: 800; text-transform: uppercase; }

        .adhoc-type { border-top: 5px dashed #FF7E67; box-shadow: 0 15px 35px rgba(255, 126, 103, 0.1); }
        .adhoc-icon { width: 36px; height: 36px; background: #FF7E67; color: white; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto; font-weight: 900; font-size: 1.1rem; }
        .timer-info { display: flex; align-items: center; justify-content: center; gap: 4px; font-size: 0.7rem; color: #FF7E67; font-weight: 600; }

        .interactions-list { display: flex; flex-direction: column; gap: 10px; }
        .contact-item { display: flex; align-items: center; gap: 15px; padding: 12px 18px; border-radius: 24px; }
        .contact-avatar { width: 44px; height: 44px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 800; color: white; background-size: cover; background-position: center; box-shadow: 0 4px 12px rgba(0,0,0,0.1); }
        .contact-info h4 { margin: 0; font-size: 1rem; font-weight: 700; color: #333; }
        .contact-info span { font-size: 0.75rem; color: var(--text-secondary); }
        
        .empty-msg { font-size: 0.8rem; color: #999; text-align: center; padding: 10px; width: 100%; }
        .add-room-btn { background: none; border: none; color: var(--primary-color); cursor: pointer; }

        .modal-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.4); backdrop-filter: blur(8px); z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 20px; }
        .create-room-modal-card { width: 100%; max-width: 360px; background: white; border-radius: 32px; padding: 35px 30px 30px; box-shadow: 0 25px 50px rgba(0,0,0,0.2); position: relative; }
        .close-btn { position: absolute; top: 20px; right: 20px; background: rgba(0,0,0,0.05); border: none; color: #999; cursor: pointer; width: 32px; height: 32px; border-radius: 50%; display: flex; align-items: center; justify-content: center; transition: background 0.2s; }
        .close-btn:hover { background: rgba(0,0,0,0.1); color: var(--primary-dark); }
        .modal-header { margin-bottom: 20px; padding-right: 30px; }
        .modal-header h3 { margin: 0; font-size: 1.3rem; color: var(--primary-dark); font-weight: 800; line-height: 1.2; }
        .modal-body { display: flex; flex-direction: column; gap: 20px; }
      `}</style>
    </div>
  );
};
