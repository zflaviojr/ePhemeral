// Dados do recebimento Pix da verificação de proprietário.
// PREENCHER: a chave Pix (CPF, CNPJ, e-mail, telefone ou chave aleatória) e o nome/cidade do recebedor.
// Enquanto `key` estiver vazia, a tela de pagamento mostra "chave não configurada" e não gera QR Code.
export const PIX_CONFIG = {
  key: '',                 // chave Pix de destino
  merchantName: 'EPHEMERAL', // nome do recebedor, até 25 caracteres, sem acento
  merchantCity: 'SAO PAULO', // cidade do recebedor, até 15 caracteres, sem acento
  amount: 19.9,            // valor da verificação em reais (PLACEHOLDER: confirmar o preço)
  txid: '***',             // identificador da transação (*** = sem identificador fixo)
};
