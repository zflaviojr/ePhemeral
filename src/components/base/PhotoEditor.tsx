import React, { useState } from 'react';
import { ImagePositioner, DEFAULT_PHOTO_POS, cropPhoto, MIN_PHOTO_ZOOM, MAX_PHOTO_ZOOM } from './ImagePositioner';
import type { PhotoPos } from './ImagePositioner';

// Tamanho do quadro de ajuste (px). A foto final é recortada nesta proporção.
const CIRCLE_SIZE = 220;
const RECT_W = 280;
const RECT_H = 168;

interface PhotoEditorProps {
  src: string;
  shape: 'circle' | 'rect';
  title: string;
  outMaxW: number;                 // largura máxima da foto final salva
  onApply: (dataUrl: string) => void;
  onCancel: () => void;
  onReplace: () => void;           // "Trocar imagem": abre o seletor de arquivo
}

// Painel de ajuste de foto: arrastar para escolher a parte visível e zoom para ampliar/reduzir.
// Ao aplicar, gera a foto já recortada e a devolve pronta para salvar.
export const PhotoEditor: React.FC<PhotoEditorProps> = ({ src, shape, title, outMaxW, onApply, onCancel, onReplace }) => {
  const [pos, setPos] = useState<PhotoPos>(DEFAULT_PHOTO_POS);
  const [zoom, setZoom] = useState(MIN_PHOTO_ZOOM);
  const [busy, setBusy] = useState(false);
  // Celular e tablet: zoom por pinça com os dedos. Computador: controle deslizante.
  const [touchScreen] = useState(() =>
    typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(pointer: coarse)').matches,
  );

  const frameW = shape === 'circle' ? CIRCLE_SIZE : RECT_W;
  const frameH = shape === 'circle' ? CIRCLE_SIZE : RECT_H;

  const apply = () => {
    setBusy(true);
    cropPhoto(src, pos, zoom, frameW, frameH, outMaxW)
      .then(onApply)
      .catch(() => { alert('Não foi possível usar essa imagem.'); })
      .finally(() => setBusy(false));
  };

  return (
    <div className="photo-editor-overlay" role="dialog" aria-modal="true" aria-label="Ajustar foto">
      <div className="photo-editor-card">
        <h3 className="photo-editor-title">{title}</h3>
        <p className="photo-editor-hint">
          {touchScreen
            ? 'Arraste com um dedo e pince com dois dedos para ampliar ou reduzir.'
            : 'Arraste a foto e use o zoom para escolher a parte que aparece.'}
        </p>
        <div className="photo-editor-stage">
          <ImagePositioner
            shape={shape}
            size={CIRCLE_SIZE}
            width={RECT_W}
            height={RECT_H}
            src={src}
            value={pos}
            zoom={zoom}
            onChange={setPos}
            onZoomChange={setZoom}
          />
        </div>
        {!touchScreen && (
          <label className="photo-editor-zoom">
            <span>Zoom</span>
            <input
              type="range"
              min={MIN_PHOTO_ZOOM}
              max={MAX_PHOTO_ZOOM}
              step={0.01}
              value={zoom}
              aria-label="Zoom da foto"
              onChange={(e) => setZoom(Number(e.target.value))}
            />
          </label>
        )}
        <div className="photo-editor-actions">
          <button type="button" className="photo-editor-secondary" onClick={onReplace} disabled={busy}>
            Trocar imagem
          </button>
          <button type="button" className="photo-editor-secondary" onClick={onCancel} disabled={busy}>
            Cancelar
          </button>
          <button type="button" className="photo-editor-primary" onClick={apply} disabled={busy}>
            Aplicar
          </button>
        </div>
      </div>

      <style>{`
        .photo-editor-overlay { position: fixed; inset: 0; z-index: 200; background: rgba(20, 12, 35, .55); display: flex; align-items: center; justify-content: center; padding: 20px; }
        .photo-editor-card { width: 100%; max-width: 340px; background: var(--pv-card, #fff); color: var(--pv-text, #333); border-radius: 24px; padding: 20px; display: flex; flex-direction: column; gap: 12px; align-items: center; box-shadow: 0 12px 40px rgba(0,0,0,.25); font-family: 'Nunito', sans-serif; }
        .photo-editor-title { margin: 0; font-family: 'Quicksand', sans-serif; font-size: 1.05rem; font-weight: 800; color: var(--pv-accent, #7C5CBF); }
        .photo-editor-hint { margin: 0; font-size: .8rem; text-align: center; color: var(--pv-sub, #777); }
        .photo-editor-stage { width: 100%; display: flex; justify-content: center; }
        .photo-editor-zoom { width: 100%; display: flex; align-items: center; gap: 10px; font-size: .85rem; font-weight: 700; color: var(--pv-accent, #7C5CBF); }
        .photo-editor-zoom input { flex: 1; accent-color: var(--pv-accent, #7C5CBF); }
        .photo-editor-actions { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; width: 100%; }
        .photo-editor-secondary, .photo-editor-primary { border: none; border-radius: 999px; padding: 9px 14px; font-family: 'Nunito', sans-serif; font-weight: 700; cursor: pointer; -webkit-tap-highlight-color: transparent; }
        .photo-editor-secondary { background: var(--pv-input-bg, #f1ecfb); color: var(--pv-accent, #7C5CBF); }
        .photo-editor-primary { background: var(--pv-accent, #7C5CBF); color: #fff; }
        .photo-editor-primary:disabled, .photo-editor-secondary:disabled { opacity: .6; cursor: default; }
      `}</style>
    </div>
  );
};
