// Formatação de preços das salas fixas. Os valores vêm do servidor (evento 'plans').
export const brl = (value: string | number) => {
  const n = typeof value === 'number' ? value : Number(value);
  return `R$ ${n.toFixed(2).replace('.', ',')}`;
};

export const formatPromoDate = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
};
