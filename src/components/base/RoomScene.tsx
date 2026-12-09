import React from 'react';

// Cena ilustrada em miniatura para cada sala. O tipo visual é inferido do nome
// da sala (não altera dados nem regras de negócio).
export type SceneKind =
  | 'cafe' | 'bar' | 'restaurant' | 'cinema' | 'shop' | 'bank' | 'church' | 'school'
  | 'club' | 'park' | 'office' | 'house' | 'building' | 'bus' | 'boat' | 'plane'
  | 'party' | 'group';

const KEYWORDS: [SceneKind, string[]][] = [
  ['cafe', ['cafe', 'café', 'starbucks', 'coffee', 'padaria']],
  ['bar', ['bar', 'barzinho', 'pub', 'boteco', 'cerveja']],
  ['restaurant', ['restaurante', 'restaurant', 'pizza', 'lanchonete', 'comida']],
  ['cinema', ['cinema', 'filme', 'teatro']],
  ['shop', ['shopping', 'loja', 'mall', 'mercado']],
  ['bank', ['banco', 'bank', 'caixa']],
  ['church', ['igreja', 'templo', 'capela', 'church']],
  ['school', ['escola', 'colégio', 'colegio', 'faculdade', 'universidade']],
  ['club', ['clube', 'academia', 'ginásio', 'ginasio']],
  ['park', ['praça', 'praca', 'parque']],
  ['office', ['escritório', 'escritorio', 'empresa', 'office']],
  ['house', ['casa', 'lar', 'home']],
  ['bus', ['ônibus', 'onibus', 'ponto', 'metrô', 'metro', 'estação', 'estacao']],
  ['boat', ['barco', 'porto', 'marina', 'praia']],
  ['plane', ['avião', 'aviao', 'aeroporto']],
  ['party', ['festa', 'show', 'balada', 'party']],
  ['group', ['grupo', 'turma', 'galera', 'encontro']],
];

export const sceneKindFromName = (name: string): SceneKind => {
  const n = (name || '').toLowerCase();
  for (const [kind, words] of KEYWORDS) {
    if (words.some(w => n.includes(w))) return kind;
  }
  return 'building';
};

const scenes: Record<SceneKind, React.ReactNode> = {
  cafe: (<>
    <rect x="16" y="36" width="32" height="14" rx="4" fill="#9b7dd4" />
    <rect x="21" y="28" width="10" height="8" rx="3" fill="#fff" stroke="#7c5cbf" strokeWidth="1.5" />
    <rect x="35" y="28" width="10" height="8" rx="3" fill="#fff" stroke="#7c5cbf" strokeWidth="1.5" />
    <path className="rs-smoke" d="M26 24 q-2 -3 0 -6 q2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
    <path className="rs-smoke d2" d="M40 24 q-2 -3 0 -6 q2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
  </>),
  bar: (<>
    <rect x="12" y="40" width="40" height="5" rx="2" fill="#7c5cbf" />
    <path d="M22 26 h12 l-1.5 12 h-9z" fill="#fff" stroke="#7c5cbf" strokeWidth="1.5" />
    <rect x="22" y="31" width="12" height="5" fill="#ffb84d" className="rs-glow" />
    <path d="M42 24 h8 l-4 8z" fill="#c4b0e8" className="rs-glow d2" />
    <line x1="46" y1="32" x2="46" y2="40" stroke="#c4b0e8" strokeWidth="1.5" />
  </>),
  restaurant: (<>
    <ellipse cx="32" cy="42" rx="18" ry="5" fill="#fff" stroke="#7c5cbf" strokeWidth="1.5" />
    <line x1="14" y1="28" x2="14" y2="46" stroke="#7c5cbf" strokeWidth="2" />
    <line x1="50" y1="28" x2="50" y2="46" stroke="#7c5cbf" strokeWidth="2" />
    <path className="rs-smoke" d="M28 36 q-2 -3 0 -6 q2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
    <path className="rs-smoke d2" d="M36 36 q-2 -3 0 -6 q2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
  </>),
  cinema: (<>
    <rect x="12" y="20" width="40" height="28" rx="3" fill="#6b4aa0" />
    <rect x="18" y="26" width="28" height="16" rx="2" fill="#ffeaa7" className="rs-flicker" />
    <rect x="16" y="46" width="32" height="3" fill="#9b7dd4" />
  </>),
  shop: (<>
    <path d="M14 26 h36 l-3 -8 h-30z" fill="#7c5cbf" />
    <rect x="16" y="26" width="32" height="24" fill="#9b7dd4" />
    <rect x="22" y="36" width="8" height="14" fill="#ffeaa7" className="rs-glow" />
    <rect x="34" y="36" width="8" height="8" fill="#c4b0e8" />
  </>),
  bank: (<>
    <path d="M12 26 L32 14 L52 26Z" fill="#7c5cbf" />
    <rect x="14" y="26" width="36" height="4" fill="#9b7dd4" />
    {[20, 27, 34, 41].map((x, i) => <rect key={x} x={x} y="32" width="3" height="16" fill="#c4b0e8" className={`rs-glow${i % 2 ? ' d2' : ''}`} />)}
    <rect x="12" y="48" width="40" height="3" fill="#6b4aa0" />
  </>),
  church: (<>
    <rect x="16" y="30" width="32" height="20" fill="#9b7dd4" />
    <path d="M14 32 L32 18 L50 32Z" fill="#7c5cbf" />
    <rect x="27" y="8" width="10" height="14" fill="#7c5cbf" />
    <rect x="30.5" y="2" width="3" height="9" fill="#ffeaa7" className="rs-glow" />
    <rect x="28" y="4" width="8" height="3" fill="#ffeaa7" />
    <path d="M28 50 Q28 42 32 42 Q36 42 36 50Z" fill="#6b4aa0" />
  </>),
  school: (<>
    <rect x="14" y="28" width="36" height="22" fill="#9b7dd4" />
    <path d="M10 28 L32 16 L54 28Z" fill="#7c5cbf" />
    <rect x="28" y="38" width="8" height="12" fill="#6b4aa0" />
    <rect x="18" y="33" width="6" height="5" fill="#ffeaa7" className="rs-glow" />
    <rect x="40" y="33" width="6" height="5" fill="#ffeaa7" className="rs-glow d2" />
    <line x1="48" y1="16" x2="48" y2="8" stroke="#7c5cbf" strokeWidth="1.5" />
    <path d="M48 8 l6 2 l-6 2z" fill="#ff6b4a" />
  </>),
  club: (<>
    <circle cx="32" cy="32" r="18" fill="#c4b0e8" />
    <path d="M18 32 q14 -8 28 0" fill="none" stroke="#7c5cbf" strokeWidth="2" />
    <path d="M22 40 q10 4 20 0" fill="none" stroke="#7c5cbf" strokeWidth="2" />
    <circle cx="32" cy="32" r="3" fill="#7c5cbf" className="rs-glow" />
  </>),
  park: (<>
    <rect x="30" y="34" width="4" height="16" fill="#8B6C42" />
    <circle className="rs-sway" cx="32" cy="26" r="11" fill="#7c5cbf" />
    <circle className="rs-sway d2" cx="26" cy="24" r="6" fill="#9b7dd4" />
    <circle className="rs-sway d2" cx="38" cy="24" r="6" fill="#9b7dd4" />
    <rect x="10" y="48" width="14" height="3" rx="1" fill="#8B6C42" />
    <rect x="40" y="48" width="14" height="3" rx="1" fill="#8B6C42" />
  </>),
  office: (<>
    <rect x="18" y="16" width="28" height="36" rx="2" fill="#9b7dd4" />
    {[0, 1, 2].map(r => [0, 1, 2].map(c => (
      <rect key={`${r}${c}`} x={22 + c * 8} y={21 + r * 9} width="5" height="5" fill={(r + c) % 2 ? '#ffeaa7' : '#c4b0e8'} className={(r + c) % 2 ? 'rs-glow' : ''} />
    )))}
  </>),
  house: (<>
    <path d="M12 32 L32 14 L52 32" stroke="#7c5cbf" strokeWidth="2.5" fill="none" strokeLinejoin="round" />
    <rect x="16" y="31" width="32" height="22" fill="#9b7dd4" />
    <rect x="27" y="40" width="10" height="13" fill="#6b4aa0" />
    <rect x="19" y="35" width="6" height="6" fill="#ffeaa7" className="rs-glow" />
    <rect x="39" y="35" width="6" height="6" fill="#ffeaa7" className="rs-glow d2" />
    <path className="rs-smoke" d="M42 14 q-2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
  </>),
  building: (<>
    <rect x="16" y="18" width="32" height="36" rx="3" fill="#9b7dd4" />
    <rect x="14" y="14" width="36" height="6" rx="2" fill="#7c5cbf" />
    {[0, 1, 2].map(r => [0, 1, 2].map(c => (
      <rect key={`${r}${c}`} x={20 + c * 9} y={24 + r * 8} width="5" height="4" fill={(r + c) % 2 ? '#ffeaa7' : '#c4b0e8'} className={(r + c) % 2 ? 'rs-glow' : ''} />
    )))}
  </>),
  bus: (<>
    <rect x="12" y="22" width="40" height="26" rx="6" fill="#9b7dd4" />
    <rect x="16" y="27" width="32" height="10" rx="2" fill="#ffeaa7" className="rs-glow" />
    <circle cx="22" cy="50" r="4" fill="#6b4aa0" />
    <circle cx="42" cy="50" r="4" fill="#6b4aa0" />
  </>),
  boat: (<>
    <path d="M10 38 h44 l-6 10 h-32z" fill="#7c5cbf" />
    <rect x="28" y="22" width="8" height="16" fill="#fff" stroke="#7c5cbf" strokeWidth="1.5" />
    <path className="rs-bob" d="M8 52 q6 -4 12 0 t12 0 t12 0 t12 0" fill="none" stroke="#b89be5" strokeWidth="2" />
  </>),
  plane: (<>
    <path className="rs-fly" d="M10 30 L54 24 L50 30 L54 36 L10 30z" fill="#7c5cbf" />
    <path d="M28 30 L38 30 L30 42 L24 40z" fill="#9b7dd4" />
    <path className="rs-smoke" d="M10 32 q-4 2 -8 0" fill="none" stroke="#b89be5" strokeWidth="1.5" />
  </>),
  party: (<>
    <circle cx="32" cy="18" r="6" fill="#c4b0e8" stroke="#9b7dd4" strokeWidth="1" className="rs-glow" />
    <line className="rs-glow" x1="32" y1="24" x2="18" y2="44" stroke="#ffeaa7" strokeWidth="1" />
    <line className="rs-glow d2" x1="32" y1="24" x2="46" y2="44" stroke="#ffeaa7" strokeWidth="1" />
    <g className="rs-bounce"><circle cx="24" cy="38" r="2.5" fill="#fff" /><rect x="22.5" y="40" width="3" height="6" fill="#fff" /></g>
    <g className="rs-bounce d2"><circle cx="34" cy="37" r="2.5" fill="#fff" /><rect x="32.5" y="39" width="3" height="6" fill="#fff" /></g>
    <g className="rs-bounce d3"><circle cx="42" cy="38" r="2.5" fill="#fff" /><rect x="40.5" y="40" width="3" height="6" fill="#fff" /></g>
  </>),
  group: (<>
    <g className="rs-bounce"><circle cx="22" cy="30" r="4" fill="#fff" /><rect x="18" y="35" width="8" height="12" rx="3" fill="#fff" /></g>
    <g className="rs-bounce d2"><circle cx="42" cy="30" r="4" fill="#fff" /><rect x="38" y="35" width="8" height="12" rx="3" fill="#fff" /></g>
    <g className="rs-bounce d3"><circle cx="32" cy="24" r="5" fill="#ffeaa7" /><rect x="27" y="31" width="10" height="16" rx="4" fill="#ffeaa7" /></g>
  </>),
};

const STYLES = `
.rs-smoke { animation: rsSmoke 2.6s ease-out infinite; }
.rs-smoke.d2 { animation-delay: 1.2s; }
@keyframes rsSmoke { 0% { opacity: .8; transform: translateY(0); } 100% { opacity: 0; transform: translateY(-10px); } }
.rs-glow { animation: rsGlow 2.4s ease-in-out infinite; }
.rs-glow.d2 { animation-delay: .8s; }
@keyframes rsGlow { 0%,100% { opacity: .45; } 50% { opacity: 1; } }
.rs-flicker { animation: rsFlicker 3s infinite; }
@keyframes rsFlicker { 0%,40%,100% { opacity: 1; } 20% { opacity: .35; } }
.rs-sway { transform-origin: 32px 40px; animation: rsSway 3.2s ease-in-out infinite; }
.rs-sway.d2 { animation-delay: .6s; }
@keyframes rsSway { 0%,100% { transform: rotate(-2deg); } 50% { transform: rotate(2deg); } }
.rs-bounce { animation: rsBounce 1.2s ease-in-out infinite; }
.rs-bounce.d2 { animation-delay: .4s; }
.rs-bounce.d3 { animation-delay: .8s; }
@keyframes rsBounce { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-2px); } }
.rs-bob { animation: rsBob 2.4s ease-in-out infinite; }
@keyframes rsBob { 0%,100% { transform: translateX(0); } 50% { transform: translateX(-3px); } }
.rs-fly { animation: rsFly 4s ease-in-out infinite; }
@keyframes rsFly { 0%,100% { transform: translate(0,0); } 50% { transform: translate(3px,-2px); } }
@media (prefers-reduced-motion: reduce) { .rs-smoke, .rs-glow, .rs-flicker, .rs-sway, .rs-bounce, .rs-bob, .rs-fly { animation: none; } }
`;

interface RoomSceneProps {
  name: string;
  ephemeral?: boolean;
  size?: number;
  /** Só o SVG, sem moldura própria (a moldura vem do contêiner da tela). */
  bare?: boolean;
}

export const RoomScene = React.memo<RoomSceneProps>(({ name, ephemeral = false, size = 64, bare = false }) => {
  const kind = sceneKindFromName(name);
  if (bare) {
    return (
      <>
        <svg viewBox="0 0 64 64" width={size} height={size} fill="none" aria-hidden="true" data-scene={kind}>
          {scenes[kind]}
        </svg>
        <style>{STYLES}</style>
      </>
    );
  }
  return (
    <div className={`rs-frame ${ephemeral ? 'rs-ephemeral' : 'rs-fixed'}`} style={{ width: size + 24, height: size + 24 }}>
      <svg viewBox="0 0 64 64" width={size} height={size} fill="none" aria-hidden="true" data-scene={kind}>
        {scenes[kind]}
      </svg>
      <style>{`
        .rs-frame { position: relative; display: flex; align-items: center; justify-content: center; border-radius: 22px; background: rgba(255,255,255,0.92); }
        .rs-fixed { border: 2px solid #c4b0e8; }
        .rs-ephemeral { border: 2px dashed rgba(124,92,191,0.5); }
        .rs-ephemeral::before { content: ''; position: absolute; inset: -4px; border-radius: 26px; background: radial-gradient(circle, rgba(155,125,212,0.18) 0%, transparent 70%); animation: rsEther 3s ease-in-out infinite; pointer-events: none; }
        @keyframes rsEther { 0%,100% { opacity: .4; } 50% { opacity: .9; } }
        ${STYLES}
      `}</style>
    </div>
  );
});
