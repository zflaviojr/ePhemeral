// Gera o payload "copia e cola" do Pix estático (BR Code, padrão EMV/BCB).
// Campos: 00 versão, 26 conta Pix (GUI + chave), 52 MCC, 53 moeda (986 = BRL),
// 54 valor (opcional), 58 país, 59 recebedor, 60 cidade, 62 txid, 63 CRC16.

const field = (id: string, value: string) => `${id}${value.length.toString().padStart(2, '0')}${value}`;

// CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF), exigido pelo BR Code.
export function crc16(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

const strip = (text: string, max: number) =>
  text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, max);

export interface PixPayloadInput {
  key: string;
  receiverName: string;
  city: string;
  amount?: number;
  txid?: string;
}

export function buildPixPayload({ key, receiverName, city, amount, txid = '***' }: PixPayloadInput): string {
  const merchant = field('00', 'br.gov.bcb.pix') + field('01', key);
  let payload =
    field('00', '01') +
    field('26', merchant) +
    field('52', '0000') +
    field('53', '986') +
    (amount ? field('54', amount.toFixed(2)) : '') +
    field('58', 'BR') +
    field('59', strip(receiverName, 25) || 'RECEBEDOR') +
    field('60', strip(city, 15) || 'BRASIL') +
    field('62', field('05', txid.slice(0, 25) || '***'));
  payload += '6304';
  return payload + crc16(payload);
}
