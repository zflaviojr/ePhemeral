'use strict';

// Imagens (avatar, banner, foto de sala e mídia de chat): o cliente envia data URL pelo socket,
// o servidor confere o tipo pelos bytes do arquivo, grava no PostgreSQL e serve por HTTP com cache.
const crypto = require('crypto');

const IMAGE_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
};

const DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp|gif|avif|bmp));base64,([A-Za-z0-9+/]+=*)$/;

// Confere a assinatura do arquivo: o tipo declarado precisa bater com os bytes.
// SVG é recusado de propósito (pode carregar script).
function sniffMime(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') return 'image/gif';
  if (buf.toString('ascii', 4, 8) === 'ftyp' && buf.toString('ascii', 8, 12) === 'avif') return 'image/avif';
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  return null;
}

// data URL de imagem -> { mime, data } ou null (tipo não permitido, tamanho excedido ou arquivo que não é imagem).
function parseImageDataUrl(value, maxChars) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxChars) return null;
  const m = DATA_URL_RE.exec(value);
  if (!m) return null;
  const data = Buffer.from(m[2], 'base64');
  if (data.length === 0 || sniffMime(data) !== m[1]) return null;
  return { mime: m[1], data };
}

// Chave curta do conteúdo de uma imagem (a data URL inteira, como texto). Calculada igual no cliente
// (src/utils/imageKey.ts): assim o cliente sabe se a imagem dele já está no servidor sem reenviar 1 MB.
function imageKey(text) {
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 33) + c) >>> 0;
  }
  return `${text.length.toString(36)}-${h1.toString(36)}-${h2.toString(36)}`;
}

module.exports = { IMAGE_MIME, sniffMime, parseImageDataUrl, imageKey };
