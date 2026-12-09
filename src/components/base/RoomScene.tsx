import React from 'react';

// Cena ilustrada em miniatura para cada sala. O tipo visual é inferido do nome
// da sala (não altera dados nem regras de negócio).
export type SceneKind =
  | 'petisco' | 'mall' | 'busstation' | 'gas'
  | 'conv' | 'icecream' | 'pizzeria' | 'snack' | 'cruise' | 'course' | 'shoe'
  | 'barber' | 'aesthetic' | 'salon' | 'clinic' | 'pet' | 'pharmacy' | 'supermarket'
  | 'clothes' | 'foodpark' | 'fair' | 'waterpark' | 'dance' | 'theater' | 'cafe' | 'bar'
  | 'restaurant' | 'cinema' | 'shop' | 'bank' | 'church' | 'university' | 'school'
  | 'library' | 'bookstore' | 'music' | 'gym' | 'club' | 'pool' | 'court' | 'field'
  | 'park' | 'office' | 'house' | 'train' | 'car' | 'bus' | 'parking' | 'boat' | 'plane'
  | 'zoo' | 'airport' | 'party' | 'group' | 'building';

// Ordem importa: termos mais específicos vêm antes dos genéricos.
const KEYWORDS: [SceneKind, string[]][] = [
  ['petisco', ['petiscaria', 'petiscos', 'petisco', 'espetinho', 'espetaria', 'espetos', 'espeto']],
  ['busstation', ['rodoviária', 'rodoviaria']],
  ['gas', ['posto de combustível', 'posto de combustivel', 'posto de gasolina', 'posto', 'combustível', 'combustivel', 'gasolina']],
  ['conv', ['conveniência', 'conveniencia']],
  ['icecream', ['sorveteria', 'sorvete', 'sorvetes', 'gelateria']],
  ['pizzeria', ['pizzaria', 'pizzeria', 'pizza', 'pizza hut']],
  ['snack', ['lanchonete', 'hamburgueria', 'hamburguer', 'hambúrguer', 'lanche', "mcdonald's", 'mcdonalds', 'burger king', 'kfc']],
  ['cruise', ['cruzeiro', 'navio', 'navios']],
  ['course', ['curso', 'cursos', 'idiomas', 'treinamento']],
  ['barber', ['barbearia', 'barbeiro', 'barbershop']],
  ['aesthetic', ['clínica de estética', 'clinica de estetica', 'estética', 'estetica', 'spa']],
  ['salon', ['salão de beleza', 'salao de beleza', 'salão', 'salao', 'cabeleireiro', 'beleza']],
  ['clinic', ['clínica', 'clinica', 'centro médico', 'centro medico', 'hospital', 'consultório', 'consultorio']],
  ['pet', ['petshop', 'pet shop', 'pet', 'veterinária', 'veterinaria']],
  ['pharmacy', ['farmácia', 'farmacia', 'drogaria']],
  ['supermarket', ['supermercado', 'hipermercado', 'mercado']],
  ['clothes', ['loja de roupas', 'roupas', 'roupa', 'boutique']],
  ['shoe', ['calçados', 'calcados', 'calçado', 'calcado', 'sapataria', 'sapatos', 'tênis', 'tenis']],
  ['foodpark', ['praça de alimentação', 'praca de alimentacao', 'food park', 'food court', 'foodpark']],
  ['fair', ['parque de diversões', 'parque de diversoes', 'parque de diversão', 'diversões', 'diversoes']],
  ['waterpark', ['parque aquático', 'parque aquatico', 'aquático', 'aquatico']],
  ['dance', ['academia de dança', 'academia de danca', 'dança', 'danca', 'balé', 'bale']],
  ['theater', ['teatro']],
  ['cafe', ['cafe', 'café', 'starbucks', 'coffee', 'padaria']],
  ['bar', ['bar', 'barzinho', 'pub', 'boteco', 'cerveja']],
  ['restaurant', ['restaurante', 'restaurant', 'comida']],
  ['cinema', ['cinema', 'filme']],
  ['mall', ['shopping', 'shopping center', 'mall']],
  ['shop', ['loja', 'lojas']],
  ['bank', ['banco', 'bank', 'caixa']],
  ['church', ['igreja', 'templo', 'capela', 'church']],
  ['university', ['universidade', 'faculdade', 'campus']],
  ['school', ['escola', 'colégio', 'colegio']],
  ['library', ['biblioteca']],
  ['bookstore', ['livraria', 'livrarias']],
  ['music', ['música', 'musica', 'banda', 'estúdio', 'estudio']],
  ['gym', ['academia', 'musculação', 'musculacao', 'fitness', 'crossfit']],
  ['club', ['clube', 'ginásio', 'ginasio']],
  ['pool', ['piscina', 'natação', 'natacao']],
  ['court', ['quadra', 'basquete', 'vôlei', 'volei', 'jogos']],
  ['field', ['campo de futebol', 'futebol', 'estádio', 'estadio', 'campo']],
  ['park', ['praça', 'praca', 'parque']],
  ['office', ['escritório', 'escritorio', 'empresa', 'office']],
  ['house', ['casa', 'lar', 'home']],
  ['train', ['trem', 'trens', 'metrô', 'metro', 'estação', 'estacao', 'ferrovia', 'trilho']],
  ['car', ['carro', 'carros', 'automóvel', 'automovel', 'táxi', 'taxi', 'uber']],
  ['bus', ['ônibus', 'onibus', 'ponto']],
  ['parking', ['estacionamento', 'garagem', 'parking']],
  ['boat', ['barco', 'porto', 'marina', 'praia']],
  ['airport', ['aeroporto', 'aeroportos', 'airport']],
  ['plane', ['avião', 'aviao', 'aviões', 'avioes', 'avião de passageiros']],
  ['zoo', ['zoológico', 'zoologico', 'zoo']],
  ['party', ['festa', 'show', 'balada', 'party']],
  ['group', ['grupo', 'turma', 'galera', 'encontro']],
];

// Casa a palavra inteira (ou plural simples), para que "bar" não pegue "barbearia" nem "barco".
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WORD_RES: [SceneKind, RegExp[]][] = KEYWORDS.map(([kind, words]) => [
  kind,
  words.map(w => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(w)}s?($|[^\\p{L}\\p{N}])`, 'u')),
]);

export const sceneKindFromName = (name: string): SceneKind => {
  const n = (name || '').toLowerCase();
  for (const [kind, res] of WORD_RES) {
    if (res.some(re => re.test(n))) return kind;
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
    <rect x="9" y="41" width="46" height="4" rx="2" fill="#9b7dd4" />
    <path d="M14 41 Q14 22 32 22 Q50 22 50 41Z" fill="#fff" stroke="#7c5cbf" strokeWidth="2" />
    <circle cx="32" cy="18" r="2.5" fill="#7c5cbf" />
    <path className="rs-smoke" d="M27 16 q-2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
    <path className="rs-smoke d2" d="M37 16 q-2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
    <rect x="5" y="26" width="2.5" height="18" rx="1" fill="#7c5cbf" />
    <rect x="56.5" y="26" width="2.5" height="18" rx="1" fill="#7c5cbf" />
    <rect x="14" y="46" width="36" height="3" rx="1.5" fill="#c4b0e8" />
  </>),
  snack: (<>
    <path d="M14 26 Q14 12 32 12 Q50 12 50 26Z" fill="#9b7dd4" />
    <path className="rs-bob" d="M12 30 q5 -3 10 0 t10 0 t10 0 t10 0 t10 0" fill="none" stroke="#c4b0e8" strokeWidth="3" strokeLinecap="round" />
    <rect x="12" y="34" width="40" height="5" rx="2.5" fill="#6b4aa0" />
    <rect x="12" y="40" width="40" height="5" rx="2.5" fill="#ffb84d" className="rs-glow" />
    <path d="M14 47 H50 Q50 52 46 52 H18 Q14 52 14 47Z" fill="#9b7dd4" />
  </>),
  pizzeria: (<>
    <path d="M32 54 L8 20 Q32 8 56 20 Z" fill="#ffeaa7" stroke="#7c5cbf" strokeWidth="2" strokeLinejoin="round" />
    <path d="M8 20 Q32 8 56 20 L52 25 Q32 16 12 25Z" fill="#9b7dd4" />
    <circle className="rs-glow" cx="24" cy="30" r="3" fill="#ff6b4a" />
    <circle className="rs-glow d2" cx="36" cy="36" r="3" fill="#ff6b4a" />
    <circle className="rs-glow" cx="30" cy="42" r="2.5" fill="#ff6b4a" />
  </>),
  icecream: (<>
    <path d="M22 32 L32 56 L42 32Z" fill="#ffb84d" stroke="#7c5cbf" strokeWidth="1.5" strokeLinejoin="round" />
    <circle cx="26" cy="26" r="8" fill="#9b7dd4" />
    <circle cx="38" cy="26" r="8" fill="#c4b0e8" />
    <circle className="rs-bounce" cx="32" cy="16" r="7" fill="#ffeaa7" />
  </>),
  gas: (<>
    <rect x="10" y="10" width="36" height="4" rx="2" fill="#9b7dd4" />
    <rect x="14" y="16" width="24" height="34" rx="2" fill="#7c5cbf" />
    <rect x="18" y="21" width="16" height="9" rx="1" fill="#ffeaa7" className="rs-glow" />
    <path d="M38 26 Q48 26 48 38 V46" fill="none" stroke="#9b7dd4" strokeWidth="3" strokeLinecap="round" />
    <rect x="44" y="44" width="8" height="6" rx="2" fill="#6b4aa0" />
    <rect x="8" y="50" width="48" height="3" rx="1.5" fill="#6b4aa0" />
  </>),
  conv: (<>
    <rect x="12" y="26" width="40" height="26" rx="2" fill="#9b7dd4" />
    <rect x="9" y="19" width="46" height="8" rx="2" fill="#7c5cbf" />
    <path d="M14 27 V19 M22 27 V19 M30 27 V19 M38 27 V19 M46 27 V19" stroke="#c4b0e8" strokeWidth="1" />
    <rect x="20" y="31" width="24" height="5" rx="2.5" fill="#ffeaa7" className="rs-glow" />
    <rect x="28" y="40" width="8" height="12" fill="#6b4aa0" />
    <rect x="16" y="40" width="8" height="8" fill="#c4b0e8" />
  </>),
  busstation: (<>
    <rect x="8" y="10" width="48" height="5" rx="2" fill="#7c5cbf" />
    <rect x="10" y="15" width="3" height="33" fill="#6b4aa0" />
    <rect x="51" y="15" width="3" height="33" fill="#6b4aa0" />
    <rect x="20" y="24" width="24" height="16" rx="3" fill="#9b7dd4" />
    <rect x="23" y="27" width="18" height="6" rx="1" fill="#ffeaa7" className="rs-glow" />
    <circle cx="26" cy="42" r="2.5" fill="#6b4aa0" />
    <circle cx="38" cy="42" r="2.5" fill="#6b4aa0" />
    <rect x="16" y="48" width="32" height="3" rx="1.5" fill="#c4b0e8" />
  </>),
  course: (<>
    <rect x="12" y="16" width="40" height="26" rx="3" fill="#fff" stroke="#7c5cbf" strokeWidth="2" />
    <rect x="18" y="22" width="28" height="2.5" rx="1" fill="#c4b0e8" />
    <rect x="18" y="28" width="22" height="2.5" rx="1" fill="#c4b0e8" />
    <rect x="18" y="34" width="26" height="2.5" rx="1" fill="#c4b0e8" />
    <path d="M42 42 L40 54 L44 51 L48 54 L46 42Z" fill="#ff6b4a" />
    <circle className="rs-glow" cx="46" cy="38" r="4" fill="#ffb84d" />
  </>),
  cruise: (<>
    <rect x="20" y="12" width="20" height="8" rx="2" fill="#c4b0e8" />
    <rect x="14" y="20" width="36" height="8" rx="2" fill="#9b7dd4" />
    <rect x="34" y="6" width="6" height="6" fill="#6b4aa0" />
    <circle className="rs-glow" cx="20" cy="16" r="1.5" fill="#ffeaa7" />
    <circle className="rs-glow d2" cx="30" cy="16" r="1.5" fill="#ffeaa7" />
    <circle className="rs-glow" cx="26" cy="24" r="1.5" fill="#ffeaa7" />
    <circle className="rs-glow d2" cx="38" cy="24" r="1.5" fill="#ffeaa7" />
    <path d="M8 32 H56 L50 44 H14Z" fill="#7c5cbf" />
    <path className="rs-bob" d="M4 52 q7 -4 14 0 t14 0 t14 0 t14 0" fill="none" stroke="#b89be5" strokeWidth="2" />
  </>),
  shoe: (<>
    <path d="M10 44 V30 Q10 26 16 28 L30 34 L44 36 Q56 37 56 44Z" fill="#7c5cbf" />
    <path d="M22 35 l4 2 M28 37 l4 2" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" />
    <rect x="8" y="44" width="48" height="5" rx="2" fill="#c4b0e8" />
  </>),
  cinema: (<>
    <rect x="12" y="20" width="40" height="28" rx="3" fill="#6b4aa0" />
    <rect x="18" y="26" width="28" height="16" rx="2" fill="#ffeaa7" className="rs-flicker" />
    <rect x="16" y="46" width="32" height="3" fill="#9b7dd4" />
  </>),
  shop: (<>
    <path d="M18 26 Q18 14 24 14 Q30 14 30 26" fill="none" stroke="#7c5cbf" strokeWidth="2.5" strokeLinecap="round" />
    <rect x="11" y="26" width="20" height="22" rx="2" fill="#9b7dd4" />
    <circle className="rs-glow" cx="21" cy="36" r="2.2" fill="#ffeaa7" />
    <path d="M40 30 Q40 20 46 20 Q52 20 52 30" fill="none" stroke="#6b4aa0" strokeWidth="2.5" strokeLinecap="round" />
    <rect x="34" y="30" width="20" height="18" rx="2" fill="#7c5cbf" />
    <circle className="rs-glow d2" cx="43" cy="40" r="2.2" fill="#ffeaa7" />
    <rect x="8" y="50" width="48" height="3" rx="1.5" fill="#c4b0e8" />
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
    <g className="rs-fly">
      <path d="M8 22 L14 22 L20 32 L8 32Z" fill="#9b7dd4" />
      <path d="M26 32 L36 32 L30 16 L24 16Z" fill="#9b7dd4" />
      <path d="M26 36 L36 36 L32 42 L24 42Z" fill="#c4b0e8" />
      <rect x="6" y="30" width="50" height="8" rx="4" fill="#7c5cbf" />
      <path d="M52 30 Q58 32 52 38Z" fill="#7c5cbf" />
      {[14, 20, 26, 32, 38, 44].map(x => <circle key={x} cx={x} cy="34" r="1.3" fill="#ffeaa7" className="rs-glow" />)}
    </g>
    <path className="rs-smoke" d="M4 34 q-3 1 -6 0" fill="none" stroke="#b89be5" strokeWidth="1.5" />
  </>),
  airport: (<>
    <rect x="28" y="26" width="8" height="24" fill="#9b7dd4" />
    <rect x="21" y="18" width="22" height="9" rx="2" fill="#7c5cbf" />
    <rect x="25" y="20" width="14" height="4" fill="#ffeaa7" className="rs-glow" />
    <line x1="32" y1="18" x2="32" y2="8" stroke="#7c5cbf" strokeWidth="1.5" />
    <circle className="rs-glow" cx="32" cy="8" r="2" fill="#ff6b4a" />
    <path className="rs-smoke" d="M18 12 q-4 -4 0 -8" fill="none" stroke="#b89be5" strokeWidth="1.2" />
    <path className="rs-smoke d2" d="M46 12 q4 -4 0 -8" fill="none" stroke="#b89be5" strokeWidth="1.2" />
    <rect x="14" y="50" width="36" height="3" rx="1" fill="#6b4aa0" />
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
  mall: (<>
    <rect x="16" y="16" width="32" height="6" rx="2" fill="#c4b0e8" />
    <rect x="3" y="26" width="58" height="22" rx="3" fill="#9b7dd4" />
    <rect x="3" y="26" width="58" height="5" rx="2" fill="#7c5cbf" />
    <rect x="8" y="34" width="6" height="6" fill="#ffeaa7" className="rs-glow" />
    <rect x="18" y="34" width="6" height="6" fill="#c4b0e8" />
    <rect x="28" y="34" width="8" height="6" fill="#ffeaa7" className="rs-glow d2" />
    <rect x="40" y="34" width="6" height="6" fill="#c4b0e8" />
    <rect x="50" y="34" width="6" height="6" fill="#ffeaa7" className="rs-glow" />
    <rect x="8" y="42" width="12" height="6" fill="#c4b0e8" />
    <rect x="25" y="40" width="14" height="12" fill="#6b4aa0" />
    <rect x="44" y="42" width="12" height="6" fill="#c4b0e8" />
    <rect x="1" y="50" width="62" height="3" rx="1.5" fill="#6b4aa0" />
  </>),
  petisco: (<>
    <path d="M14 42 H50 Q48 53 32 53 Q16 53 14 42Z" fill="#fff" stroke="#7c5cbf" strokeWidth="2" />
    <line x1="24" y1="46" x2="20" y2="8" stroke="#7c5cbf" strokeWidth="2.5" strokeLinecap="round" />
    <line x1="40" y1="46" x2="44" y2="8" stroke="#7c5cbf" strokeWidth="2.5" strokeLinecap="round" />
    <circle className="rs-glow" cx="22" cy="18" r="4" fill="#ff6b4a" />
    <circle className="rs-glow d2" cx="21" cy="28" r="4" fill="#ffb84d" />
    <circle className="rs-glow" cx="23" cy="38" r="4" fill="#ff6b4a" />
    <circle className="rs-glow d2" cx="42" cy="18" r="4" fill="#ffb84d" />
    <circle className="rs-glow" cx="43" cy="28" r="4" fill="#ff6b4a" />
    <path className="rs-smoke" d="M30 12 q-2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
    <path className="rs-smoke d2" d="M34 12 q-2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
  </>),
  university: (<>
    <path className="rs-sway" d="M32 16 L56 26 L32 36 L8 26Z" fill="#7c5cbf" />
    <path d="M18 31 V41 Q32 49 46 41 V31 L32 37Z" fill="#9b7dd4" />
    <line x1="52" y1="26" x2="52" y2="40" stroke="#ffeaa7" strokeWidth="1.5" />
    <circle className="rs-glow" cx="52" cy="42" r="2.5" fill="#ffeaa7" />
  </>),
  barber: (<>
    <rect x="24" y="8" width="16" height="4" rx="2" fill="#7c5cbf" />
    <rect x="26" y="12" width="12" height="38" rx="2" fill="#fff" stroke="#7c5cbf" strokeWidth="1.5" />
    <line x1="27" y1="20" x2="37" y2="26" stroke="#9b7dd4" strokeWidth="3" className="rs-glow" />
    <line x1="27" y1="30" x2="37" y2="36" stroke="#c4b0e8" strokeWidth="3" className="rs-glow d2" />
    <line x1="27" y1="40" x2="37" y2="46" stroke="#9b7dd4" strokeWidth="3" className="rs-glow" />
    <rect x="24" y="50" width="16" height="4" rx="2" fill="#7c5cbf" />
  </>),
  aesthetic: (<>
    <path d="M32 44 Q20 38 22 24 Q32 30 32 44Z" fill="#9b7dd4" />
    <path d="M32 44 Q44 38 42 24 Q32 30 32 44Z" fill="#9b7dd4" />
    <path className="rs-glow" d="M32 44 Q28 32 32 16 Q36 32 32 44Z" fill="#c4b0e8" />
    <line x1="16" y1="48" x2="48" y2="48" stroke="#7c5cbf" strokeWidth="2" strokeLinecap="round" />
  </>),
  salon: (<>
    <ellipse cx="32" cy="26" rx="13" ry="15" fill="#fff" stroke="#7c5cbf" strokeWidth="2" />
    <ellipse cx="32" cy="26" rx="8" ry="10" fill="#c4b0e8" className="rs-glow" />
    <rect x="29.5" y="40" width="5" height="14" rx="2" fill="#9b7dd4" />
    <path className="rs-glow d2" d="M48 10 l1.5 4 l4 1.5 l-4 1.5 l-1.5 4 l-1.5 -4 l-4 -1.5 l4 -1.5z" fill="#ffeaa7" />
  </>),
  clinic: (<>
    <rect x="16" y="16" width="32" height="36" rx="3" fill="#fff" stroke="#7c5cbf" strokeWidth="1.5" />
    <rect x="29" y="21" width="6" height="18" rx="1" fill="#7c5cbf" className="rs-glow" />
    <rect x="23" y="27" width="18" height="6" rx="1" fill="#7c5cbf" className="rs-glow" />
    <rect x="28" y="44" width="8" height="8" fill="#9b7dd4" />
  </>),
  pet: (<>
    <ellipse cx="32" cy="40" rx="10" ry="8" fill="#9b7dd4" />
    <circle className="rs-bounce" cx="18" cy="28" r="4.5" fill="#7c5cbf" />
    <circle className="rs-bounce d2" cx="27" cy="20" r="4.5" fill="#7c5cbf" />
    <circle className="rs-bounce d3" cx="37" cy="20" r="4.5" fill="#7c5cbf" />
    <circle className="rs-bounce" cx="46" cy="28" r="4.5" fill="#7c5cbf" />
  </>),
  pharmacy: (<>
    <g transform="rotate(-45 30 34)">
      <rect x="12" y="28" width="36" height="12" rx="6" fill="#9b7dd4" />
      <rect x="30" y="28" width="18" height="12" rx="6" fill="#fff" stroke="#7c5cbf" strokeWidth="1" />
    </g>
    <rect x="46" y="8" width="5" height="14" rx="1" fill="#7c5cbf" className="rs-glow" />
    <rect x="42" y="12" width="13" height="5" rx="1" fill="#7c5cbf" className="rs-glow" />
  </>),
  supermarket: (<>
    <path d="M8 18 h8 l6 26 h24" fill="none" stroke="#7c5cbf" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    <rect x="20" y="24" width="28" height="14" rx="2" fill="#9b7dd4" />
    <circle className="rs-glow" cx="28" cy="30" r="3" fill="#ffb84d" />
    <circle className="rs-glow d2" cx="38" cy="30" r="3" fill="#ffeaa7" />
    <circle cx="26" cy="46" r="3" fill="#6b4aa0" />
    <circle cx="44" cy="46" r="3" fill="#6b4aa0" />
  </>),
  clothes: (<>
    <path className="rs-sway" d="M22 14 L12 20 L6 30 L14 34 L18 28 V52 H46 V28 L50 34 L58 30 L52 20 L42 14 Q32 22 22 14Z" fill="#9b7dd4" stroke="#7c5cbf" strokeWidth="1.5" strokeLinejoin="round" />
  </>),
  foodpark: (<>
    <path d="M10 30 L32 14 L54 30Z" fill="#7c5cbf" />
    <path d="M22 22 L26 30 M32 18 L32 30 M42 22 L38 30" stroke="#c4b0e8" strokeWidth="1.5" />
    <rect x="14" y="36" width="36" height="4" rx="2" fill="#9b7dd4" />
    <rect x="16" y="40" width="3" height="12" fill="#6b4aa0" />
    <rect x="45" y="40" width="3" height="12" fill="#6b4aa0" />
    <circle className="rs-glow" cx="20" cy="30" r="1.8" fill="#ffeaa7" />
    <circle className="rs-glow d2" cx="44" cy="30" r="1.8" fill="#ffeaa7" />
    <path className="rs-smoke" d="M30 30 q-2 -3 0 -6 q2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
  </>),
  fair: (<>
    <circle cx="32" cy="30" r="16" fill="none" stroke="#7c5cbf" strokeWidth="2" />
    <path d="M32 30 V14 M32 30 L48 30 M32 30 V46 M32 30 L16 30" stroke="#9b7dd4" strokeWidth="1.5" />
    <circle className="rs-glow" cx="32" cy="14" r="3" fill="#ffb84d" />
    <circle className="rs-glow d2" cx="48" cy="30" r="3" fill="#ff6b4a" />
    <circle className="rs-glow" cx="32" cy="46" r="3" fill="#9b7dd4" />
    <circle className="rs-glow d2" cx="16" cy="30" r="3" fill="#c4b0e8" />
    <path d="M22 56 L32 30 L42 56" fill="none" stroke="#6b4aa0" strokeWidth="2" />
  </>),
  waterpark: (<>
    <rect x="8" y="16" width="8" height="34" rx="2" fill="#9b7dd4" />
    <path d="M14 18 h14 q14 0 16 14 q2 10 12 12" fill="none" stroke="#7c5cbf" strokeWidth="5" strokeLinecap="round" />
    <circle className="rs-glow" cx="52" cy="46" r="3" fill="#c4b0e8" />
    <path className="rs-bob" d="M6 54 q6 -4 12 0 t12 0 t12 0 t12 0" fill="none" stroke="#b89be5" strokeWidth="2" />
  </>),
  dance: (<>
    <circle cx="32" cy="14" r="5" fill="#7c5cbf" />
    <path d="M32 21 V36 M32 36 L24 50 M32 36 L40 50 M32 26 L24 34 M32 26 L40 34" stroke="#7c5cbf" strokeWidth="3" strokeLinecap="round" />
    <path className="rs-sway" d="M18 22 q14 -12 28 0" fill="none" stroke="#c4b0e8" strokeWidth="2" strokeLinecap="round" />
  </>),
  theater: (<>
    <rect x="10" y="12" width="44" height="6" rx="2" fill="#7c5cbf" />
    <path className="rs-sway" d="M12 18 Q22 30 14 50 H22 Q28 30 18 18Z" fill="#9b7dd4" />
    <path className="rs-sway d2" d="M52 18 Q42 30 50 50 H42 Q36 30 46 18Z" fill="#9b7dd4" />
    <rect x="14" y="48" width="36" height="4" rx="1" fill="#6b4aa0" />
    <circle className="rs-glow" cx="32" cy="34" r="3" fill="#ffeaa7" />
  </>),
  train: (<>
    <rect x="14" y="20" width="36" height="26" rx="5" fill="#9b7dd4" />
    <rect x="18" y="25" width="7" height="7" rx="1" fill="#ffeaa7" className="rs-glow" />
    <rect x="28" y="25" width="7" height="7" rx="1" fill="#ffeaa7" className="rs-glow d2" />
    <rect x="38" y="25" width="7" height="7" rx="1" fill="#ffeaa7" className="rs-glow" />
    <line x1="14" y1="38" x2="50" y2="38" stroke="#7c5cbf" strokeWidth="1.5" />
    <circle cx="22" cy="48" r="3.5" fill="#6b4aa0" />
    <circle cx="42" cy="48" r="3.5" fill="#6b4aa0" />
    <line x1="6" y1="54" x2="58" y2="54" stroke="#c4b0e8" strokeWidth="2" />
    <path className="rs-smoke" d="M46 16 q-2 -3 0 -6" fill="none" stroke="#b89be5" strokeWidth="1.2" />
  </>),
  car: (<>
    <path d="M10 40 V32 L18 22 H40 L50 32 V40Z" fill="#7c5cbf" />
    <path d="M20 32 L24 25 H36 L42 32Z" fill="#ffeaa7" className="rs-glow" />
    <rect x="8" y="38" width="48" height="4" rx="2" fill="#9b7dd4" />
    <circle cx="20" cy="44" r="5" fill="#6b4aa0" />
    <circle cx="44" cy="44" r="5" fill="#6b4aa0" />
  </>),
  library: (<>
    <rect x="12" y="10" width="40" height="44" rx="2" fill="#fff" stroke="#7c5cbf" strokeWidth="2" />
    <line x1="12" y1="28" x2="52" y2="28" stroke="#7c5cbf" strokeWidth="1.5" />
    <line x1="12" y1="42" x2="52" y2="42" stroke="#7c5cbf" strokeWidth="1.5" />
    <rect x="16" y="15" width="4" height="10" fill="#9b7dd4" />
    <rect x="22" y="16" width="4" height="9" fill="#c4b0e8" />
    <rect x="28" y="14" width="4" height="11" fill="#7c5cbf" />
    <rect x="16" y="32" width="4" height="8" fill="#c4b0e8" />
    <rect x="22" y="32" width="4" height="8" fill="#7c5cbf" />
    <rect x="28" y="33" width="4" height="7" fill="#9b7dd4" className="rs-glow" />
    <rect x="16" y="46" width="4" height="6" fill="#7c5cbf" />
    <rect x="22" y="46" width="4" height="6" fill="#9b7dd4" />
  </>),
  bookstore: (<>
    <rect x="12" y="44" width="40" height="6" rx="2" fill="#7c5cbf" />
    <rect x="16" y="37" width="34" height="6" rx="2" fill="#9b7dd4" />
    <rect x="12" y="30" width="36" height="6" rx="2" fill="#c4b0e8" />
    <rect x="18" y="23" width="28" height="6" rx="2" fill="#ffb84d" className="rs-glow" />
    <path d="M46 12 l1 3 l3 1 l-3 1 l-1 3 l-1 -3 l-3 -1 l3 -1z" fill="#ffeaa7" className="rs-glow d2" />
  </>),
  music: (<>
    <circle cx="24" cy="44" r="5" fill="#7c5cbf" />
    <circle cx="42" cy="40" r="5" fill="#9b7dd4" />
    <rect x="28" y="20" width="2.5" height="24" fill="#7c5cbf" />
    <rect x="46" y="16" width="2.5" height="24" fill="#7c5cbf" />
    <rect x="28" y="18" width="20.5" height="4" fill="#7c5cbf" className="rs-glow" />
  </>),
  gym: (<>
    <rect x="8" y="24" width="6" height="20" rx="2" fill="#6b4aa0" />
    <rect x="15" y="28" width="5" height="12" rx="1.5" fill="#7c5cbf" />
    <rect x="20" y="30" width="24" height="4" rx="2" fill="#c4b0e8" />
    <rect x="44" y="28" width="5" height="12" rx="1.5" fill="#7c5cbf" />
    <rect x="50" y="24" width="6" height="20" rx="2" fill="#6b4aa0" />
  </>),
  pool: (<>
    <rect x="8" y="30" width="48" height="18" rx="4" fill="#9b7dd4" />
    <path className="rs-bob" d="M10 36 q5 -3 10 0 t10 0 t10 0 t10 0" fill="none" stroke="#fff" strokeWidth="2" />
    <path d="M50 14 v14 M50 18 h4 M50 22 h4" stroke="#7c5cbf" strokeWidth="2" fill="none" strokeLinecap="round" />
  </>),
  court: (<>
    <rect x="8" y="16" width="48" height="32" rx="3" fill="#9b7dd4" />
    <rect x="12" y="20" width="40" height="24" fill="none" stroke="#fff" strokeWidth="1.5" />
    <line x1="32" y1="20" x2="32" y2="44" stroke="#fff" strokeWidth="1.5" />
    <circle cx="32" cy="32" r="4" fill="none" stroke="#fff" strokeWidth="1.5" />
    <circle className="rs-bounce" cx="46" cy="28" r="3.5" fill="#ffb84d" />
  </>),
  field: (<>
    <rect x="8" y="16" width="48" height="32" rx="3" fill="#9b7dd4" />
    <line x1="32" y1="16" x2="32" y2="48" stroke="#fff" strokeWidth="1.5" />
    <circle cx="32" cy="32" r="6" fill="none" stroke="#fff" strokeWidth="1.5" />
    <rect x="8" y="27" width="5" height="10" fill="none" stroke="#fff" strokeWidth="1.5" />
    <rect x="51" y="27" width="5" height="10" fill="none" stroke="#fff" strokeWidth="1.5" />
    <circle className="rs-bounce" cx="44" cy="40" r="3" fill="#fff" />
  </>),
  parking: (<>
    <rect x="6" y="10" width="52" height="44" rx="5" fill="#9b7dd4" />
    <path d="M14 14 V50 M24 14 V50 M40 14 V50 M50 14 V50" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" />
    <rect x="22" y="22" width="20" height="26" rx="6" fill="#7c5cbf" />
    <path d="M26 22 L28 16 H36 L38 22Z" fill="#c4b0e8" />
    <rect x="28" y="17" width="8" height="3" rx="1" fill="#ffeaa7" className="rs-glow" />
    <circle className="rs-glow" cx="26" cy="46" r="1.5" fill="#ffeaa7" />
    <circle className="rs-glow d2" cx="38" cy="46" r="1.5" fill="#ffeaa7" />
    <circle cx="14" cy="16" r="5" fill="#7c5cbf" />
    <text x="14" y="19" textAnchor="middle" fontSize="8" fontWeight="800" fill="#fff" fontFamily="Arial, sans-serif">P</text>
  </>),
  zoo: (<>
    <circle cx="18" cy="16" r="4.5" fill="#7c5cbf" />
    <circle cx="46" cy="16" r="4.5" fill="#7c5cbf" />
    <circle cx="32" cy="32" r="18" fill="#7c5cbf" />
    <circle cx="32" cy="34" r="11" fill="#ffeaa7" />
    <circle cx="27" cy="31" r="2" fill="#6b4aa0" className="rs-glow" />
    <circle cx="37" cy="31" r="2" fill="#6b4aa0" className="rs-glow d2" />
    <path d="M29 38 h6 l-3 3z" fill="#6b4aa0" />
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
