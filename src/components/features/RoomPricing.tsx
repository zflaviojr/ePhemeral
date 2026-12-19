import React, { useEffect, useState } from 'react';
import { useEphemeralStore, type PricingInfo, type DurationKey } from '../../hooks/useEphemeralStore';
import { ChevronLeft, Sparkles, Clock, ArrowRight, Loader2 } from 'lucide-react';

interface RoomPricingProps {
  roomId: string;
  onBack: () => void;
  onNext: () => void;
}

const brl = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;

// "2027-03-10" -> "10/03/2027"
const formatDate = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
};

// Tela informativa antes da verificação: tempos de sala, valor normal e promocional.
export const RoomPricing: React.FC<RoomPricingProps> = ({ roomId, onBack, onNext }) => {
  const { rooms, getPricing, setRoomDuration } = useEphemeralStore();
  const room = rooms.find(r => r.id === roomId);
  const [pricing, setPricing] = useState<PricingInfo | null>(null);
  // Tempo escolhido nesta tela (uma opção). Começa com o que já estiver salvo na sala.
  const [selected, setSelected] = useState<DurationKey | undefined>(() => room?.durationKey);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Grava o tempo escolhido no servidor; o Pix da próxima tela sai com esse valor.
  const handleNext = async () => {
    if (!selected) return;
    setSaving(true);
    setSaveError(null);
    const res = await setRoomDuration(roomId, selected);
    setSaving(false);
    if (res.ok) {
      onNext();
      return;
    }
    setSaveError(res.error?.startsWith('limit_')
      ? 'Você atingiu o limite de salas fixas para este tempo. Escolha outro tempo ou apague uma sala.'
      : 'Não foi possível salvar o tempo escolhido. Tente novamente.');
  };

  useEffect(() => {
    let cancelled = false;
    getPricing().then(res => { if (!cancelled) setPricing(res); });
    return () => { cancelled = true; };
  }, [getPricing]);

  return (
    <div className="pricing-screen ph-theme animate-fade-in">
      <header className="pricing-header">
        <button type="button" className="ph-back-btn" onClick={onBack} aria-label="Voltar">
          <ChevronLeft size={24} />
        </button>
        <div>
          <h1>Tempo da sala</h1>
          <p>{room ? <>Sala <strong>{room.name}</strong></> : 'Sala não encontrada'}</p>
        </div>
      </header>

      <div className="pricing-body">
        {(room?.verification?.status === 'not_validated' || room?.verification?.status === 'unvalidated') && (
          <div className={`pricing-reason ${room.verification.status === 'unvalidated' ? 'final' : ''}`} role="alert">
            <strong>{room.verification.status === 'unvalidated' ? 'Sala não validada' : 'Verificação não concluída'}</strong>
            <p>{room.verification.reason || 'O comprovante ou o documento não pôde ser conferido.'}</p>
            {room.verification.status === 'unvalidated'
              ? <p className="pricing-reason-note">Ela some da descoberta em 10 minutos.</p>
              : <p className="pricing-reason-note">Você pode enviar outro comprovante e o documento.</p>}
          </div>
        )}
        <div className="pricing-hero">
          <Sparkles size={22} />
          <div>
            <h2>Verifique sua sala fixa</h2>
            <p>Escolha um tempo para a sala. O Pix da próxima tela sai com o valor escolhido.</p>
          </div>
        </div>

        {!pricing && (
          <div className="pricing-loading"><Loader2 size={22} className="spin" /> Carregando valores...</div>
        )}
        {pricing && !pricing.ok && (
          <p className="pricing-error">Não foi possível carregar os valores agora. Tente novamente.</p>
        )}

        {pricing && pricing.ok && (
          <>
            {pricing.promoActive && (
              <div className="promo-banner">
                <Clock size={16} /> Promoção válida até <strong>{formatDate(pricing.promoUntil)}</strong>
              </div>
            )}
            <ul className="tier-list">
              {pricing.tiers.map(tier => {
                const isChosen = tier.key === selected;
                return (
                  <li
                    key={tier.key}
                    className={`tier-card ${isChosen ? 'chosen' : ''}`}
                    role="radio"
                    aria-checked={isChosen}
                    tabIndex={0}
                    onClick={() => { setSelected(tier.key); setSaveError(null); }}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(tier.key); setSaveError(null); } }}
                  >
                    <div className="tier-left">
                      <span className="tier-label">{tier.label}</span>
                    </div>
                    <div className="tier-prices">
                      {pricing.promoActive ? (
                        <>
                          <span className="tier-normal">{brl(tier.priceCents)}</span>
                          <span className="tier-promo">{brl(tier.promoCents)}</span>
                        </>
                      ) : (
                        <span className="tier-promo">{brl(tier.priceCents)}</span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            {pricing.promoActive && (
              <p className="promo-note">Valor promocional aplicado enquanto a promoção estiver válida (até {formatDate(pricing.promoUntil)}).</p>
            )}
          </>
        )}

        {saveError && <p className="pricing-error">{saveError}</p>}
        <button type="button" className="pricing-next" onClick={handleNext} disabled={!pricing || !pricing.ok || !selected || saving}>
          {saving ? <><Loader2 size={18} className="spin" /> Salvando...</> : <>Seguir <ArrowRight size={18} /></>}
        </button>
      </div>

      <style>{`
        .pricing-screen { min-height: 100dvh; background: var(--pv-bg); color: var(--pv-text); font-family: 'Nunito', sans-serif; padding-bottom: 40px; }
        .pricing-header { display: flex; align-items: center; gap: 12px; padding: 16px 20px 22px; background: var(--pv-header); color: #fff; }
        .pricing-reason { background: rgba(255, 126, 103, .12); border: 1px solid rgba(255, 126, 103, .35); color: var(--pv-text); border-radius: 18px; padding: 14px 16px; margin-bottom: 14px; font-size: 14px; line-height: 1.45; }
        .pricing-reason strong { color: #E0553D; font-weight: 800; }
        .pricing-reason p { margin: 6px 0 0; }
        .pricing-reason-note { font-size: 12px; opacity: .8; }
        .pricing-reason.final { background: rgba(224, 85, 61, .14); }
        .pricing-header h1 { font-family: 'Quicksand', sans-serif; font-size: 20px; margin: 0; font-weight: 700; }
        .pricing-header p { margin: 2px 0 0; font-size: 13px; opacity: .9; }
        .pricing-back { background: rgba(255,255,255,.18); border: none; color: #fff; width: 38px; height: 38px; border-radius: 50%; display: flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; }

        .pricing-body { padding: 20px 16px 0; display: flex; flex-direction: column; gap: 14px; }
        .pricing-hero { display: flex; gap: 12px; align-items: flex-start; background: var(--pv-card); border-radius: 22px; padding: 16px; color: var(--pv-accent); box-shadow: 0 4px 20px rgba(124,92,191,.12); }
        .pricing-hero h2 { margin: 0 0 4px; font-family: 'Quicksand', sans-serif; font-size: 16px; color: var(--pv-text); }
        .pricing-hero p { margin: 0; font-size: 13px; color: var(--pv-sub); line-height: 1.45; }

        .promo-banner { display: flex; align-items: center; gap: 8px; justify-content: center; background: var(--pv-accent); color: #fff; border-radius: 14px; padding: 10px 12px; font-size: 13px; }
        .tier-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
        .tier-card { display: flex; align-items: center; justify-content: space-between; gap: 10px; background: var(--pv-card); border-radius: 18px; padding: 14px 16px; border: 2px solid transparent; box-shadow: 0 2px 10px rgba(124,92,191,.08); }
        .tier-card { cursor: pointer; transition: background .2s, border-color .2s; }
        .tier-card.chosen { border-color: var(--pv-accent); background: var(--pv-accent); color: #fff; }
        .tier-card.chosen .tier-label, .tier-card.chosen .tier-promo, .tier-card.chosen .tier-normal { color: #fff; }
        .tier-left { display: flex; flex-direction: column; gap: 4px; }
        .tier-label { font-family: 'Quicksand', sans-serif; font-weight: 700; font-size: 16px; }
        .tier-chosen { align-self: flex-start; font-size: 10px; font-weight: 800; letter-spacing: .4px; text-transform: uppercase; color: #fff; background: var(--pv-accent); border-radius: 8px; padding: 2px 7px; }
        .tier-prices { display: flex; flex-direction: column; align-items: flex-end; font-variant-numeric: tabular-nums; }
        .tier-normal { font-size: 12px; color: var(--pv-sub); text-decoration: line-through; }
        .tier-promo { font-family: 'Quicksand', sans-serif; font-weight: 700; font-size: 18px; color: var(--pv-accent); }
        .promo-note { margin: 0; font-size: 12px; color: var(--pv-sub); text-align: center; }
        .pricing-loading { display: flex; align-items: center; gap: 8px; justify-content: center; color: var(--pv-sub); padding: 24px 0; }
        .pricing-error { color: #e67e22; text-align: center; font-weight: 700; }

        .pricing-next { margin-top: 8px; height: 56px; border-radius: 20px; border: none; background: var(--pv-accent); color: #fff; font-family: 'Quicksand', sans-serif; font-weight: 700; font-size: 17px; display: flex; align-items: center; justify-content: center; gap: 8px; cursor: pointer; }
        .pricing-next:disabled { opacity: .5; cursor: default; }
        .pricing-next:not(:disabled):active { transform: scale(.98); }
        .spin { animation: spin 1s linear infinite; }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
      `}</style>
    </div>
  );
};
