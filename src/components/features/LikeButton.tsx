import { Heart } from 'lucide-react';

interface LikeButtonProps {
  liked: boolean;
  count: number;
  onToggle: () => void;
}

// Coração roxo vazio = não curtido; coração roxo preenchido = curtido. Tocar alterna o estado.
export const LikeButton: React.FC<LikeButtonProps> = ({ liked, count, onToggle }) => (
  <button
    type="button"
    className={`msg-like-btn ${liked ? 'is-liked' : ''}`}
    onClick={onToggle}
    aria-pressed={liked}
    aria-label={liked ? 'Descurtir' : 'Curtir'}
    title={liked ? 'Descurtir' : 'Curtir'}
  >
    <Heart size={14} strokeWidth={2.2} fill={liked ? 'currentColor' : 'none'} />
    {count > 0 && <span>{count}</span>}
  </button>
);
