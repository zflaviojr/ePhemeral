// Blip curto e baixo para mensagens privadas recebidas. Gerado com Web Audio, sem arquivo de som.
let ctx: AudioContext | null = null;

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) ctx = new Ctor();
  return ctx;
}

// Navegadores só liberam o áudio depois de um gesto do usuário. Destrava o contexto no primeiro
// toque, clique ou tecla, para que o blip possa tocar quando a DM chegar.
if (typeof window !== 'undefined') {
  const unlock = () => {
    const audio = getContext();
    if (audio && audio.state !== 'running') void audio.resume();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
    window.removeEventListener('touchstart', unlock);
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
  window.addEventListener('touchstart', unlock);
}

export function playDirectMessageBlip(): void {
  const audio = getContext();
  if (!audio) return;
  // Navegadores exigem um gesto do usuário antes do primeiro som; se ainda estiver suspenso, tenta retomar.
  if (audio.state === 'suspended') void audio.resume();

  const now = audio.currentTime;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = 'sine';
  // Pequena queda de frequência, para soar como um "blip" e não como um tom seco.
  osc.frequency.setValueAtTime(880, now);
  osc.frequency.exponentialRampToValueAtTime(660, now + 0.12);
  // Baixo, mas audível: pico de 0,2 e queda em 0,16 s.
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.2, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
  osc.connect(gain).connect(audio.destination);
  osc.start(now);
  osc.stop(now + 0.17);
}
