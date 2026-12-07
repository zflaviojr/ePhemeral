import React, { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface SideTabProps {
  side: 'left' | 'right';
  variant: 'white' | 'room';
  icon: React.ReactNode;
  label: string;
  onAction: () => void;
}

/**
 * Aba lateral fixa que pode ser recolhida até a borda da tela.
 * Ação principal + alça para recolher/expandir.
 */
export const SideTab: React.FC<SideTabProps> = ({ side, variant, icon, label, onAction }) => {
  const [collapsed, setCollapsed] = useState(false);
  const isLeft = side === 'left';

  // Quando recolhida, só a alça (na borda externa) continua visível.
  const hiddenTransform = isLeft ? 'translateX(calc(-100% + 14px))' : 'translateX(calc(100% - 14px))';

  const handleIcon = isLeft
    ? (collapsed ? <ChevronRight size={11} /> : <ChevronLeft size={11} />)
    : (collapsed ? <ChevronLeft size={11} /> : <ChevronRight size={11} />);

  const handle = (
    <button
      className="side-tab-handle"
      onClick={() => setCollapsed(c => !c)}
      aria-label={collapsed ? 'Expandir botão' : 'Recolher botão'}
      aria-expanded={!collapsed}
    >
      {handleIcon}
    </button>
  );

  const action = (
    <button className="side-tab-action" onClick={onAction} aria-label={label} title={label}>
      {icon}
      <span>{label}</span>
    </button>
  );

  return (
    <div
      className={`side-tab side-tab-${side} side-tab-${variant} ${collapsed ? 'collapsed' : ''}`}
      style={{ transform: collapsed ? hiddenTransform : 'none' }}
    >
      {isLeft ? <>{handle}{action}</> : <>{action}{handle}</>}
    </div>
  );
};
