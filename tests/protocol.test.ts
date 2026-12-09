import { describe, expect, it } from 'vitest';
import { isContentPong, PROTOCOL_VERSION } from '../shared/protocol';

describe('isContentPong', () => {
  it('accepts a valid pong response', () => {
    expect(
      isContentPong({
        type: 'CONTENT_PONG',
        version: PROTOCOL_VERSION,
        pageUrl: 'https://example.com',
        pageTitle: 'Example'
      })
    ).toBe(true);
  });

  it('rejects invalid payloads', () => {
    expect(isContentPong(null)).toBe(false);
    expect(isContentPong({ type: 'CONTENT_PONG' })).toBe(false);
    expect(
      isContentPong({ type: 'OTHER', version: 1, pageUrl: 'x', pageTitle: 'y' })
    ).toBe(false);
  });
});
