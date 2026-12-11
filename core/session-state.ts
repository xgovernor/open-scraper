import type { SelectionPreview, SessionState } from '../shared/types';

export const TAB_CLOSED_MARKER = '__TAB_CLOSED__';
export const BLOCKED_MARKER_PREFIX = '__BLOCKED__:';

export function isRecoveryPausedSession(session: SessionState | null): boolean {
  if (!session || session.status !== 'paused') return false;
  return (
    session.lastError === TAB_CLOSED_MARKER ||
    Boolean(session.lastError?.startsWith(BLOCKED_MARKER_PREFIX))
  );
}

export function sessionMatchesPreview(
  session: SessionState | null,
  preview: SelectionPreview | null
): boolean {
  if (!session || !preview) return false;
  if (session.config.itemSelector !== preview.itemSelector) return false;
  return (
    session.config.startUrl === preview.pageUrl ||
    (Boolean(session.currentUrl) && session.currentUrl === preview.pageUrl) ||
    (Boolean(session.config.frameUrl) && session.config.frameUrl === preview.pageUrl)
  );
}

export function canResumePausedSession(
  session: SessionState | null,
  preview: SelectionPreview | null,
  forceResume = false
): boolean {
  if (!session || session.status !== 'paused') return false;
  return forceResume || isRecoveryPausedSession(session) || sessionMatchesPreview(session, preview);
}
