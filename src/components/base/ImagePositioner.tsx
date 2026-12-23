import React, { useEffect, useRef, useState } from 'react';

export interface PhotoPos {
  x: number; // 0 a 1 (horizontal)
  y: number; // 0 a 1 (vertical)
}

export const DEFAULT_PHOTO_POS: PhotoPos = { x: 0.5, y: 0.5 };

// Converte a posição salva para o valor de background-position usado nas telas de perfil.
export const photoPosCss = (pos?: PhotoPos | null): string => {
  const p = pos ?? DEFAULT_PHOTO_POS;
  return `${p.x * 100}% ${p.y * 100}%`;
};

export const MIN_PHOTO_ZOOM = 1;
export const MAX_PHOTO_ZOOM = 3;

interface ImagePositionerProps {
  src: string;
  value: PhotoPos;
  onChange: (value: PhotoPos) => void;
  shape: 'circle' | 'rect';
  zoom?: number;   // 1 = preenche o quadro; maior amplia a foto
  onZoomChange?: (zoom: number) => void; // pinça com dois dedos (toque)
  size?: number;   // lado do círculo (shape circle), em px
  width?: number;  // largura do retângulo (shape rect), em px; padrão 100%
  height?: number; // altura do retângulo (shape rect), em px
  className?: string;
}

// Mostra a foto recortada no formato final (círculo ou retângulo arredondado) e
// permite arrastar para escolher a parte visível. No círculo, a área fora dele fica escurecida.
export const ImagePositioner: React.FC<ImagePositionerProps> = ({
  src, value, onChange, shape, zoom = 1, onZoomChange, size = 200, width, height = 150, className = '',
}) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [frameW, setFrameW] = useState(0);
  const [frameH, setFrameH] = useState(0);
  const drag = useRef<{ startX: number; startY: number; offX: number; offY: number } | null>(null);
  // Toques ativos (para pinça): id do ponteiro -> posição atual.
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; zoom: number } | null>(null);

  useEffect(() => {
    const img = new Image();
    img.onload = () => setNatural({ w: img.naturalWidth, h: img.naturalHeight });
    img.src = src;
  }, [src]);

  useEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const measure = () => { setFrameW(el.clientWidth); setFrameH(el.clientHeight); };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Tamanho da imagem renderizada: preenche o quadro (cover) e depois aplica o zoom.
  const baseScale = natural && frameW && frameH ? Math.max(frameW / natural.w, frameH / natural.h) : 0;
  const scale = baseScale * zoom;
  const imgW = natural ? natural.w * scale : 0;
  const imgH = natural ? natural.h * scale : 0;
  const rangeX = frameW - imgW; // <= 0
  const rangeY = frameH - imgH; // <= 0

  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

  const startDragAt = (x: number, y: number) => {
    drag.current = { startX: x, startY: y, offX: value.x * rangeX, offY: value.y * rangeY };
  };

  const distanceOfTouches = () => {
    const [a, b] = Array.from(touches.current.values());
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!natural) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.current.size === 2) {
      // Segundo dedo: passa a pinçar (zoom) e para de arrastar.
      drag.current = null;
      pinch.current = { dist: Math.max(1, distanceOfTouches()), zoom };
    } else if (touches.current.size === 1) {
      startDragAt(e.clientX, e.clientY);
    }
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (touches.current.has(e.pointerId)) {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (pinch.current && touches.current.size >= 2 && onZoomChange) {
      const ratio = distanceOfTouches() / pinch.current.dist;
      onZoomChange(clamp(pinch.current.zoom * ratio, MIN_PHOTO_ZOOM, MAX_PHOTO_ZOOM));
      return;
    }
    if (!drag.current) return;
    const nextX = clamp(drag.current.offX + (e.clientX - drag.current.startX), rangeX, 0);
    const nextY = clamp(drag.current.offY + (e.clientY - drag.current.startY), rangeY, 0);
    onChange({
      x: rangeX < -0.5 ? nextX / rangeX : 0.5,
      y: rangeY < -0.5 ? nextY / rangeY : 0.5,
    });
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    touches.current.delete(e.pointerId);
    if (touches.current.size < 2) pinch.current = null;
    if (touches.current.size === 1) {
      // Um dedo sobrou depois da pinça: continua arrastando a partir dele.
      const [p] = Array.from(touches.current.values());
      startDragAt(p.x, p.y);
    } else {
      drag.current = null;
    }
  };

  const isCircle = shape === 'circle';

  return (
    <div
      ref={frameRef}
      className={`ip-frame ip-${shape} ${className}`}
      style={{
        width: isCircle ? size : (width ?? '100%'),
        height: isCircle ? size : height,
        backgroundImage: `url(${src})`,
        backgroundSize: natural ? `${imgW}px ${imgH}px` : 'cover',
        backgroundRepeat: 'no-repeat',
        backgroundPosition: photoPosCss(value),
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      role="img"
      aria-label="Arraste para ajustar o enquadramento da foto"
    >
      {isCircle && <div className="ip-shade" aria-hidden="true" />}
      <style>{`
        .ip-frame { position: relative; overflow: hidden; touch-action: none; cursor: grab; user-select: none; -webkit-user-select: none; }
        .ip-frame:active { cursor: grabbing; }
        .ip-frame.ip-rect { border-radius: inherit; }
        .ip-shade {
          position: absolute; inset: 0; border-radius: 50%; pointer-events: none;
          box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.55);
          outline: 2px solid rgba(255, 255, 255, 0.9);
        }
      `}</style>
    </div>
  );
};

// Gera a foto já recortada e ampliada como o usuário ajustou no painel, para salvar
// como imagem comum (as telas de perfil mostram essa imagem sem precisar de posição extra).
// frameW/frameH: tamanho do quadro de ajuste em px; outMaxW: largura da imagem final.
export const cropPhoto = (
  src: string,
  pos: PhotoPos,
  zoom: number,
  frameW: number,
  frameH: number,
  outMaxW: number,
): Promise<string> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const base = Math.max(frameW / img.naturalWidth, frameH / img.naturalHeight);
      const s = base * zoom;
      const rangeX = frameW - img.naturalWidth * s;
      const rangeY = frameH - img.naturalHeight * s;
      const sx = (-pos.x * rangeX) / s;
      const sy = (-pos.y * rangeY) / s;
      const sw = frameW / s;
      const sh = frameH / s;

      // Não amplia além da resolução da foto original: usa a largura do recorte em pixels da fonte.
      const outW = Math.max(1, Math.min(outMaxW, Math.round(sw)));
      const outH = Math.round(outW * (frameH / frameW));
      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return reject(new Error('canvas indisponível'));
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => reject(new Error('imagem inválida'));
    img.src = src;
  });
