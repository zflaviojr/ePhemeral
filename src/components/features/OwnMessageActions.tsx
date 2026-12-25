import { useEffect, useState } from 'react';
import { Check, Pencil, Trash2, X } from 'lucide-react';

// Mesmo prazo do servidor (lib/config.cjs EDIT_WINDOW_MS): 1 minuto após o envio.
export const EDIT_WINDOW_MS = 60 * 1000;

interface OwnMessageActionsProps {
  text: string;
  timestamp: number;
  canEdit: boolean; // false para fotos: só dá para apagar
  onSave: (text: string) => void;
  onDelete: () => void;
}

// Ações do autor de uma mensagem enviada há menos de 1 minuto: editar o texto e apagar.
// Depois do prazo o componente não mostra nada. O servidor confere o mesmo prazo.
export const OwnMessageActions: React.FC<OwnMessageActionsProps> = ({ text, timestamp, canEdit, onSave, onDelete }) => {
  const [now, setNow] = useState(() => Date.now());
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const open = now - timestamp <= EDIT_WINDOW_MS;

  // Enquanto o prazo está aberto, revalida a cada segundo para esconder os botões quando ele fechar.
  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [open]);

  if (!open) return null;

  if (editing) {
    const save = () => {
      const clean = draft.trim();
      if (clean && clean !== text) onSave(clean);
      setEditing(false);
    };
    return (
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
    );
  }

  return (
    <div className="msg-actions">
      {canEdit && (
        <button
          type="button"
          className="msg-action-btn"
          onClick={() => {
            setDraft(text);
            setEditing(true);
          }}
        >
          <Pencil size={13} /> Editar
        </button>
      )}
      <button type="button" className="msg-action-btn" onClick={onDelete}>
        <Trash2 size={13} /> Apagar
      </button>
    </div>
  );
};
