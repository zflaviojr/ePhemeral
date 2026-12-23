// Chave de conteúdo de uma imagem (data URL). É o mesmo cálculo de lib/media.cjs (imageKey) no servidor:
// o app compara a chave da foto local com a guardada e só reenvia a foto quando ela mudou.
export function imageKey(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 33) + c) >>> 0;
  }
  return `${text.length.toString(36)}-${h1.toString(36)}-${h2.toString(36)}`;
}
