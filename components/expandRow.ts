import type React from 'react';

/**
 * A table row that opens a detail row: reachable and usable by keyboard
 * (Tab to focus, Enter or Space to open/close), announced as expandable.
 */
export function expandRowProps(isOpen: boolean, toggle: () => void): React.HTMLAttributes<HTMLTableRowElement> {
  return {
    tabIndex: 0,
    role: 'button',
    'aria-expanded': isOpen,
    onClick: toggle,
    onKeyDown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    },
  };
}
