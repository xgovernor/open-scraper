import { describe, expect, it } from 'vitest';
import {
  estimateJsonBytes,
  estimateLogsBytes,
  estimateRowBytes,
  estimateRowsBytes,
  formatByteSize
} from '../storage/session-size';
import type { ScrapeLogEntry, StoredRow } from '../shared/types';

describe('storage/session-size', () => {
  it('estimates UTF-8 byte sizes accurately for ASCII and multi-byte Bengali text', () => {
    const asciiBytes = estimateJsonBytes({ title: 'Hello' });
    const bnBytes = estimateJsonBytes({ title: 'ঢাকা' });
    expect(asciiBytes).toBeGreaterThan(10);
    // Bengali characters take 3 bytes each in UTF-8
    expect(bnBytes).toBeGreaterThan(asciiBytes);

    const row: StoredRow = {
      sessionId: 's1',
      pageIndex: 1,
      sourceUrl: 'https://example.com',
      fingerprint: 'fp1',
      dedupeKey: null,
      data: { col1: 'Test Value' },
      createdAt: '2026-12-11T00:00:00.000Z'
    };
    expect(estimateRowBytes(row)).toBeGreaterThan(50);
    expect(estimateRowsBytes([row, row])).toBe(estimateRowBytes(row) * 2);

    const log: ScrapeLogEntry = {
      id: 'log_1',
      sessionId: 's1',
      ts: '2026-12-11T00:00:00.000Z',
      level: 'info',
      event: 'run.started',
      message: 'Started'
    };
    expect(estimateLogsBytes([log])).toBeGreaterThan(40);
  });

  it('formats byte sizes cleanly across B, KB, MB, and GB', () => {
    expect(formatByteSize(0)).toBe('0 B');
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(1536)).toBe('1.5 KB');
    expect(formatByteSize(2.4 * 1024 * 1024)).toBe('2.4 MB');
    expect(formatByteSize(1.25 * 1024 * 1024 * 1024)).toBe('1.25 GB');
  });
});
