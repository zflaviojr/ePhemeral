// Dados da conta que recebe o pagamento da verificação via Pix.
// A chave vem de variáveis de ambiente do build (VITE_PIX_KEY, VITE_PIX_AMOUNT).
// Sem VITE_PIX_KEY, a tela de pagamento mostra "chave não configurada" e não gera QR.
export const PIX_KEY: string = (import.meta.env.VITE_PIX_KEY as string | undefined)?.trim() ?? '';
export const PIX_RECEIVER_NAME = 'EPHEMERAL';        // até 25 caracteres, sem acentos
export const PIX_CITY = 'SAO PAULO';                  // até 15 caracteres, sem acentos
export const VERIFICATION_AMOUNT: number | undefined = (() => {
  const raw = Number(import.meta.env.VITE_PIX_AMOUNT);
  return Number.isFinite(raw) && raw > 0 ? raw : undefined;
})();
