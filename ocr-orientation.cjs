// Leitura de documento fotografado em qualquer orientação.
// Tenta a foto como está (com a orientação EXIF aplicada), depois girada a 270° e 90°.
// Para na primeira leitura aceita pelo `accept`; senão devolve a melhor tentativa.
const sharp = require('sharp');

const ANGLES = [0, 270, 90];

// Imagem com a orientação EXIF aplicada e girada `angle` graus no sentido horário.
async function orientedImage(filePath, angle) {
  const upright = await sharp(filePath).rotate().toBuffer();
  return angle ? sharp(upright).rotate(angle).png().toBuffer() : upright;
}

// ocrFn(buffer) -> texto. accept(texto) -> { ok, reason, rank } (rank maior = tentativa mais próxima de aceitar).
async function ocrWithOrientations(filePath, ocrFn, accept) {
  let best = null;
  for (const angle of ANGLES) {
    const text = await ocrFn(await orientedImage(filePath, angle));
    const verdict = accept(text);
    if (verdict.ok) return { ok: true, reason: null, text, angle };
    if (!best || verdict.rank > best.verdict.rank) best = { verdict, text, angle };
  }
  return { ok: false, reason: best.verdict.reason, text: best.text, angle: best.angle };
}

module.exports = { ocrWithOrientations, orientedImage, ANGLES };
