import type { ScrapeLogEntry, SessionState, StoredRow } from '../shared/types';
import { getSessionLogs, iterateSessionRowsSync, putSession } from './db';
import { getOpfsFile } from './opfs-export';

const encoder = new TextEncoder();

export function estimateJsonBytes(value: unknown): number {
  try {
    return encoder.encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

export function estimateRowBytes(row: StoredRow): number {
  return estimateJsonBytes(row);
}

export function estimateRowsBytes(rows: StoredRow[]): number {
  let total = 0;
  for (const row of rows) {
    total += estimateRowBytes(row);
  }
  return total;
}

export function estimateLogsBytes(logs: ScrapeLogEntry[]): number {
  let total = 0;
  for (const log of logs) {
    total += estimateJsonBytes(log);
  }
  return total;
}

export function formatByteSize(bytes: number): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (safe < 1024) return `${Math.round(safe)} B`;
  const kb = safe / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export interface SessionStorageSize {
  idbBytes: number;
  opfsBytes: number;
  totalBytes: number;
}

/**
 * Computes total local storage footprint for a saved session (IndexedDB rows &
 * logs + cached OPFS CSV/JSONL files). Backfills and persists `estimatedBytes`
 * lazily for legacy sessions created before incremental byte tracking.
 */
export async function computeSessionStorageBytes(
  session: SessionState,
  persistBackfill = true
): Promise<SessionStorageSize> {
  let idbBytes = typeof session.estimatedBytes === 'number' && Number.isFinite(session.estimatedBytes)
    ? Math.max(0, session.estimatedBytes)
    : -1;

  if (idbBytes < 0) {
    let rowBytes = 0;
    await iterateSessionRowsSync(session.id, (batch) => {
      rowBytes += estimateRowsBytes(batch);
    });
    const logs = await getSessionLogs(session.id, 2000).catch(() => []);
    const metaBytes = estimateJsonBytes(session);
    idbBytes = metaBytes + rowBytes + estimateLogsBytes(logs);

    if (persistBackfill) {
      try {
        await putSession({ ...session, estimatedBytes: idbBytes });
      } catch {
        // ignore backfill persistence errors
      }
    }
  }

  let opfsBytes = 0;
  try {
    const [csvFile, jsonlFile] = await Promise.all([
      getOpfsFile(`openscrape-${session.id}.csv`),
      getOpfsFile(`openscrape-${session.id}.jsonl`)
    ]);
    if (csvFile) opfsBytes += csvFile.size;
    if (jsonlFile) opfsBytes += jsonlFile.size;
  } catch {
    // ignore OPFS read errors
  }

  return {
    idbBytes,
    opfsBytes,
    totalBytes: idbBytes + opfsBytes
  };
}
