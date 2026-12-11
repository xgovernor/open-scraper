import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  autoUpdate,
  flip,
  offset,
  shift,
  size,
  useFloating,
  type Placement
} from '@floating-ui/react-dom';
import { useTranslation } from 'react-i18next';

export interface PopupPanelProps {
  open: boolean;
  anchorEl: HTMLElement | null;
  onClose: () => void;
  ariaLabel: string;
  title?: string;
  headerMeta?: React.ReactNode;
  showCloseButton?: boolean;
  placement?: Placement;
  offsetPx?: number;
  role?: 'dialog' | 'menu';
  className?: string;
  children: React.ReactNode;
}

/**
 * Reusable viewport-aware anchored popup panel backed by @floating-ui/react-dom.
 * Renders via a fixed-position portal to document.body so it anchors directly to
 * any trigger element (including inside overflow-clipped AG Grid headers) and
 * automatically flips, shifts, and constrains max-height inside the viewport.
 */
export const PopupPanel: React.FC<PopupPanelProps> = ({
  open,
  anchorEl,
  onClose,
  ariaLabel,
  title,
  headerMeta,
  showCloseButton = false,
  placement = 'bottom-end',
  offsetPx = 6,
  role = 'dialog',
  className = '',
  children
}) => {
  const { t } = useTranslation();

  const { refs, floatingStyles, isPositioned } = useFloating({
    open,
    elements: {
      reference: anchorEl
    },
    placement,
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(offsetPx),
      flip({
        padding: 10,
        fallbackAxisSideDirection: 'end'
      }),
      shift({
        padding: 10
      }),
      size({
        padding: 10,
        apply({ availableHeight, elements }) {
          const maxH = Math.max(180, Math.floor(availableHeight));
          elements.floating.style.maxHeight = `${maxH}px`;
        }
      })
    ]
  });

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      const floatingEl = refs.floating.current;
      if (floatingEl && floatingEl.contains(target)) return;
      if (anchorEl && anchorEl.contains(target)) return;
      onClose();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [anchorEl, onClose, open, refs.floating]);

  useEffect(() => {
    if (!open || !anchorEl) return;
    if (!anchorEl.isConnected) {
      onClose();
    }
  }, [anchorEl, onClose, open]);

  if (!open || !anchorEl || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={refs.setFloating}
      className={`popup-panel${className ? ` ${className}` : ''}`}
      role={role}
      aria-label={ariaLabel}
      style={{
        ...floatingStyles,
        visibility: isPositioned ? 'visible' : 'hidden'
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {(title || showCloseButton || headerMeta) && (
        <div className="popup-panel-header">
          <div className="popup-panel-header-title">
            {title && <span className="popup-panel-title">{title}</span>}
            {headerMeta}
          </div>
          {showCloseButton && (
            <button
              type="button"
              className="selection-clear-btn"
              onClick={onClose}
              aria-label={t('common.close')}
            >
              ×
            </button>
          )}
        </div>
      )}
      <div className="popup-panel-body">{children}</div>
    </div>,
    document.body
  );
};
