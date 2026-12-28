import { useEffect, useRef, useState } from 'react';
import { Check, Pencil, Trash2, X } from 'lucide-react';

// Mesmo prazo do servidor (lib/config.cjs EDIT_WINDOW_MS): 1 minuto após o envio.
export const EDIT_WINDOW_MS = 60 * 1000;
const LONG_PRESS_MS = 450;   // segurar a mensagem abre o menu
const SWIPE_PX = 56;         // puxar para a esquerda abre o menu
const MOVE_CANCEL_PX = 10;   // mexer mais que isso cancela o segurar

interface OwnMessageActionsProps {
  enabled: boolean;          // false para mensagens de outras pessoas: só repassa os filhos
  text: string;
  timestamp: number;
  canEdit: boolean;          // false para fotos: só dá para apagar
  onSave: (text: string) => void;
  onDelete: () => void;
  children: React.ReactNode; // o balão da mensagem
}

// Envolve o balão de uma mensagem própria. Nada fica visível o tempo todo: segurar a mensagem
// ou puxá-la para a esquerda abre um menu flutuante com Editar e Apagar.
// Só funciona durante 1 minuto após o envio. O servidor confere o mesmo prazo.
export const OwnMessageActions: React.FC<OwnMessageActionsProps> = ({ enabled, text, timestamp, canEdit, onSave, onDelete, children }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const wrapRef = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const timer = useRef<number | null>(null);

  const inWindow = () => Date.now() - timestamp <= EDIT_WINDOW_MS;

  const clearTimer = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };

  // Com o menu aberto: fecha ao tocar fora, com Esc, ou quando o prazo acaba.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    const id = window.setInterval(() => {
      if (Date.now() - timestamp > EDIT_WINDOW_MS) setMenuOpen(false);
    }, 1000);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.clearInterval(id);
    };
  }, [menuOpen, timestamp]);

  // Limpa o temporizador ao desmontar.
  useEffect(() => clearTimer, []);

  if (!enabled) return <>{children}</>;

  const onPointerDown = (e: React.PointerEvent) => {
    if (editing || e.button > 0 || !inWindow()) return;
    start.current = { x: e.clientX, y: e.clientY };
    clearTimer();
    timer.current = window.setTimeout(() => {
      timer.current = null;
      start.current = null;
      setMenuOpen(true);
    }, LONG_PRESS_MS);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const s = start.current;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    // Puxada horizontal para a esquerda abre o menu.
    if (dx < -SWIPE_PX && Math.abs(dy) < MOVE_CANCEL_PX * 3) {
      clearTimer();
      start.current = null;
      if (inWindow()) setMenuOpen(true);
      return;
    }
    // Movimento grande (rolagem vertical, por exemplo) cancela o segurar.
    if (Math.abs(dx) > MOVE_CANCEL_PX || Math.abs(dy) > MOVE_CANCEL_PX) {
      clearTimer();
      start.current = null;
    }
  };

  const endGesture = () => {
    clearTimer();
    start.current = null;
  };

  if (editing) {
    const save = () => {
      const clean = draft.trim();
      if (clean && clean !== text) onSave(clean);
      setEditing(false);
    };
    return (
      <div className="own-msg-gesture">
        {children}
        <div className="msg-edit-box">
          <textarea
            value={draft}
            maxLength={2000}
            rows={2}
            autoFocus
            aria-label="Editar mensagem"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                save();
              }
              if (e.key === 'Escape') setEditing(false);
            }}
          />
          <div className="msg-edit-row">
            <button type="button" className="msg-action-btn" onClick={() => setEditing(false)} aria-label="Cancelar edição">
              <X size={14} /> Cancelar
            </button>
            <button type="button" className="msg-action-btn" onClick={save} disabled={!draft.trim()} aria-label="Salvar edição">
              <Check size={14} /> Salvar
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={wrapRef}
      className="own-msg-gesture"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endGesture}
      onPointerCancel={endGesture}
      onPointerLeave={endGesture}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
      {menuOpen && (
        <div className="msg-menu" role="menu">
          {canEdit && (
            <button
              type="button"
              role="menuitem"
              className="msg-menu-item"
              onClick={() => {
                setDraft(text);
                setEditing(true);
                setMenuOpen(false);
              }}
            >
              <Pencil size={15} /> Editar
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="msg-menu-item is-danger"
            onClick={() => {
              setMenuOpen(false);
              onDelete();
            }}
          >
            <Trash2 size={15} /> Apagar
          </button>
        </div>
      )}
    </div>
  );
};
