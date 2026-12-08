import { Heart, HeartCrack } from 'lucide-react';

interface LikeButtonProps {
  liked: boolean;
  count: number;
  onToggle: () => void;
}

// Coração roxo para curtir; quando já curtido, o botão vira coração roxo quebrado para descurtir.
export const LikeButton: React.FC<LikeButtonProps> = ({ liked, count, onToggle }) => (
  <button
    type="button"
    className={`msg-like-btn ${liked ? 'is-liked' : ''}`}
    onClick={onToggle}
    aria-pressed={liked}
    aria-label={liked ? 'Descurtir' : 'Curtir'}
    title={liked ? 'Descurtir' : 'Curtir'}
  >
    {liked ? <HeartCrack size={14} strokeWidth={2.2} /> : <Heart size={14} strokeWidth={2.2} />}
    {count > 0 && <span>{count}</span>}
  </button>
);
