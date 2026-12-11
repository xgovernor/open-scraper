import { describe, expect, it } from 'vitest';
import {
  BLOCKED_MARKER_PREFIX,
  TAB_CLOSED_MARKER,
  canResumePausedSession,
  isRecoveryPausedSession,
  sessionMatchesPreview
} from '../core/session-state';
import type { SelectionPreview, SessionState } from '../shared/types';

function makeSession(overrides: Partial<SessionState> = {}): SessionState {
  return {
    id: 'sess-1',
    status: 'paused',
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    currentPageIndex: 3,
    currentUrl: 'https://example.com/list?page=3',
    totals: {
      pagesVisited: 3,
      rowsExtracted: 30,
      rowsSaved: 30,
      duplicates: 0,
      detailsVisited: 0,
      detailsSaved: 0,
      detailsFailed: 0
    },
    config: {
      mode: 'next-button',
      name: 'example',
      startUrl: 'https://example.com/list?page=1',
      itemSelector: '.card',
      fields: [{ id: 'title', name: 'Title', kind: 'text', selector: 'h2' }],
      dedupeKeyFieldId: null,
      config: {
        delayMs: 1000,
        jitterMs: 400,
        timeoutMs: 15000,
        maxRetries: 3,
        maxPages: 100,
        maxScrollsPerPage: 100
      }
    },
    ...overrides
  };
}

function makePreview(overrides: Partial<SelectionPreview> = {}): SelectionPreview {
  return {
    itemSelector: '.card',
    itemCount: 10,
    fields: [{ id: 'title', name: 'Title', kind: 'text', selector: 'h2' }],
    rows: [],
    pageUrl: 'https://example.com/list?page=1',
    pageTitle: 'Example List',
    ...overrides
  };
}

describe('session-state helpers', () => {
  it('matches preview against either startUrl or currentUrl when selector matches', () => {
    const session = makeSession();
    expect(sessionMatchesPreview(session, makePreview({ pageUrl: 'https://example.com/list?page=1' }))).toBe(true);
    expect(sessionMatchesPreview(session, makePreview({ pageUrl: 'https://example.com/list?page=3' }))).toBe(true);
    expect(sessionMatchesPreview(session, makePreview({ pageUrl: 'https://other.com/list' }))).toBe(false);
    expect(sessionMatchesPreview(session, makePreview({ itemSelector: '.other' }))).toBe(false);

    const iframeSession = makeSession({
      config: {
        ...makeSession().config,
        startUrl: 'https://host.example.com/embed',
        frameId: 42,
        frameUrl: 'https://widget.example.net/list'
      }
    });
    expect(sessionMatchesPreview(iframeSession, makePreview({ pageUrl: 'https://widget.example.net/list' }))).toBe(true);
  });

  it('identifies tab-closed and blocked sessions as recovery-paused', () => {
    expect(isRecoveryPausedSession(makeSession({ lastError: TAB_CLOSED_MARKER }))).toBe(true);
    expect(isRecoveryPausedSession(makeSession({ lastError: `${BLOCKED_MARKER_PREFIX}captcha` }))).toBe(true);
    expect(isRecoveryPausedSession(makeSession({ lastError: 'Paused by user' }))).toBe(false);
    expect(isRecoveryPausedSession(makeSession({ status: 'done', lastError: TAB_CLOSED_MARKER }))).toBe(false);
  });

  it('keeps resume eligibility consistent for matching, recovery, unrelated, and non-paused sessions', () => {
    const userPaused = makeSession({ lastError: 'Paused by user' });
    expect(canResumePausedSession(userPaused, makePreview())).toBe(true);
    expect(canResumePausedSession(userPaused, makePreview({ pageUrl: 'https://unrelated.test' }))).toBe(false);
    expect(canResumePausedSession(userPaused, null)).toBe(false);
    expect(canResumePausedSession(userPaused, null, true)).toBe(true);

    const tabClosed = makeSession({ lastError: TAB_CLOSED_MARKER });
    expect(canResumePausedSession(tabClosed, null)).toBe(true);

    const blocked = makeSession({ lastError: `${BLOCKED_MARKER_PREFIX}rate_limit` });
    expect(canResumePausedSession(blocked, makePreview({ pageUrl: 'https://example.com/detail/99' }))).toBe(true);

    const running = makeSession({ status: 'running', lastError: TAB_CLOSED_MARKER });
    expect(canResumePausedSession(running, makePreview())).toBe(false);
  });
});
