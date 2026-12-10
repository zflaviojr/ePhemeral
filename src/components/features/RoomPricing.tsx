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
  const { rooms, getPricing } = useEphemeralStore();
  const room = rooms.find(r => r.id === roomId);
  const [pricing, setPricing] = useState<PricingInfo | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPricing().then(res => { if (!cancelled) setPricing(res); });
    return () => { cancelled = true; };
  }, [getPricing]);

  const chosen: DurationKey | undefined = room?.durationKey;

  return (
    <div className="pricing-screen ph-theme animate-fade-in">
      <header className="pricing-header">
        <button type="button" className="pricing-back" onClick={onBack} aria-label="Voltar">
          <ChevronLeft size={24} />
        </button>
        <div>
          <h1>Tempo da sala</h1>
          <p>{room ? <>Sala <strong>{room.name}</strong></> : 'Sala não encontrada'}</p>
        </div>
      </header>

      <div className="pricing-body">
        <div className="pricing-hero">
          <Sparkles size={22} />
          <div>
            <h2>Verifique sua sala fixa</h2>
            <p>Quanto mais tempo, melhor o valor por dia. A sala aparece com o selo de verificada para todos no seu raio.</p>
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
                const isChosen = tier.key === chosen;
                return (
                  <li key={tier.key} className={`tier-card ${isChosen ? 'chosen' : ''}`}>
                    <div className="tier-left">
                      <span className="tier-label">{tier.label}</span>
                      {isChosen && <span className="tier-chosen">Escolhida</span>}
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

        <button type="button" className="pricing-next" onClick={onNext} disabled={!pricing || !pricing.ok}>
          Seguir <ArrowRight size={18} />
        </button>
      </div>

      <style>{`
        .pricing-screen { min-height: 100dvh; background: var(--pv-bg); color: var(--pv-text); font-family: 'Nunito', sans-serif; padding-bottom: 40px; }
        .pricing-header { display: flex; align-items: center; gap: 12px; padding: 16px 20px 22px; background: var(--pv-header); color: #fff; }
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
        .tier-card.chosen { border-color: var(--pv-accent); }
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
