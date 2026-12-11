import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface BottomDrawerProps {
  open: boolean;
  title: string;
  ariaLabel?: string;
  onClose: () => void;
  headerActions?: React.ReactNode;
  children: React.ReactNode;
  initialHeightVh?: number;
  minHeightPx?: number;
  bodyClassName?: string;
}

const CLOSE_ANIMATION_MS = 180;

export const BottomDrawer: React.FC<BottomDrawerProps> = ({
  open,
  title,
  ariaLabel,
  onClose,
  headerActions,
  children,
  initialHeightVh = 62,
  minHeightPx = 240,
  bodyClassName
}) => {
  const { t } = useTranslation();
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);
  const [drawerHeight, setDrawerHeight] = useState<number | null>(null);
  const [isResizing, setIsResizing] = useState(false);

  const drawerRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = undefined;
    }

    if (open) {
      setRendered(true);
      setClosing(false);
    } else if (rendered) {
      setClosing(true);
      closeTimerRef.current = setTimeout(() => {
        setRendered(false);
        setClosing(false);
        closeTimerRef.current = undefined;
      }, CLOSE_ANIMATION_MS);
    }
  }, [open, rendered]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      dragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const handleResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !drawerRef.current) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = drawerRef.current.getBoundingClientRect().height;
    setIsResizing(true);

    const onMove = (moveEvent: PointerEvent) => {
      const maxH = Math.max(320, Math.round(window.innerHeight * 0.92));
      const next = Math.round(Math.max(minHeightPx, Math.min(maxH, startHeight + (startY - moveEvent.clientY))));
      setDrawerHeight(next);
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      dragCleanupRef.current = null;
      setIsResizing(false);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  }, [minHeightPx]);

  if (!rendered) return null;

  return (
    <div
      className={`bottom-drawer-backdrop${closing ? ' is-closing' : ''}`}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={drawerRef}
        className={`bottom-drawer${closing ? ' is-closing' : ''}${isResizing ? ' is-resizing' : ''}`}
        role="dialog"
        aria-label={ariaLabel ?? title}
        aria-modal="true"
        style={drawerHeight ? { height: `${drawerHeight}px` } : { height: `${initialHeightVh}vh` }}
      >
        <div
          className="bottom-drawer-resize-handle"
          role="separator"
          aria-orientation="horizontal"
          aria-label={t('common.resizePanel')}
          onPointerDown={handleResizeStart}
        >
          <span className="sheet-resize-grip" />
        </div>

        <div className="bottom-drawer-header">
          <div className="bottom-drawer-header-spacer" aria-hidden="true" />
          <h2>{title}</h2>
          <div className="bottom-drawer-header-actions">
            {headerActions}
            <button
              type="button"
              className="pill-icon-btn"
              aria-label={t('common.close')}
              title={t('common.close')}
              onClick={onClose}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        <div className={`bottom-drawer-body${bodyClassName ? ` ${bodyClassName}` : ''}`}>{children}</div>
      </aside>
    </div>
  );
};
