// Gera o payload "copia e cola" do Pix estático (BR Code, padrão EMV/BCB).
// Campos: 00 formato, 26 conta Pix (00 GUI + 01 chave), 52 MCC, 53 moeda (986 = BRL),
// 54 valor, 58 país, 59 recebedor, 60 cidade, 62 txid, 63 CRC16 (CCITT-FALSE).

const tlv = (id: string, value: string) => `${id}${String(value.length).padStart(2, '0')}${value}`;

const ascii = (text: string, max: number) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .trim()
    .slice(0, max)
    .toUpperCase() || 'NAO INFORMADO';

// CRC16-CCITT (poly 0x1021, init 0xFFFF, sem reflexão, xorout 0)
export function crc16(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export interface PixPayloadOptions {
  key: string;
  amount?: number;
  merchantName: string;
  merchantCity: string;
  txid?: string;
}

export function buildPixPayload(opts: PixPayloadOptions): string {
  const body =
    tlv('00', '01') +
    tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', opts.key.trim())) +
    tlv('52', '0000') +
    tlv('53', '986') +
    (opts.amount && opts.amount > 0 ? tlv('54', opts.amount.toFixed(2)) : '') +
    tlv('58', 'BR') +
    tlv('59', ascii(opts.merchantName, 25)) +
    tlv('60', ascii(opts.merchantCity, 15)) +
    tlv('62', tlv('05', (opts.txid || '***').slice(0, 25))) +
    '6304';
  return body + crc16(body);
}
