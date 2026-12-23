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

interface ImagePositionerProps {
  src: string;
  value: PhotoPos;
  onChange: (value: PhotoPos) => void;
  shape: 'circle' | 'rect';
  size?: number;   // lado do círculo (shape circle), em px
  height?: number; // altura do retângulo (shape rect), em px
  className?: string;
}

// Mostra a foto recortada no formato final (círculo ou retângulo arredondado) e
// permite arrastar para escolher a parte visível. No círculo, a área fora dele fica escurecida.
export const ImagePositioner: React.FC<ImagePositionerProps> = ({
  src, value, onChange, shape, size = 200, height = 150, className = '',
}) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [frameW, setFrameW] = useState(0);
  const [frameH, setFrameH] = useState(0);
  const drag = useRef<{ startX: number; startY: number; offX: number; offY: number } | null>(null);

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

  // Tamanho da imagem renderizada com background-size: cover (preenche o quadro).
  const scale = natural && frameW && frameH ? Math.max(frameW / natural.w, frameH / natural.h) : 0;
  const imgW = natural ? natural.w * scale : 0;
  const imgH = natural ? natural.h * scale : 0;
  const rangeX = frameW - imgW; // <= 0
  const rangeY = frameH - imgH; // <= 0

  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!natural) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      startX: e.clientX,
      startY: e.clientY,
      offX: value.x * rangeX,
      offY: value.y * rangeY,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const nextX = clamp(drag.current.offX + (e.clientX - drag.current.startX), rangeX, 0);
    const nextY = clamp(drag.current.offY + (e.clientY - drag.current.startY), rangeY, 0);
    onChange({
      x: rangeX < -0.5 ? nextX / rangeX : 0.5,
      y: rangeY < -0.5 ? nextY / rangeY : 0.5,
    });
  };

  const endDrag = () => { drag.current = null; };

  const isCircle = shape === 'circle';

  return (
    <div
      ref={frameRef}
      className={`ip-frame ip-${shape} ${className}`}
      style={{
        width: isCircle ? size : '100%',
        height: isCircle ? size : height,
        backgroundImage: `url(${src})`,
        backgroundSize: 'cover',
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
