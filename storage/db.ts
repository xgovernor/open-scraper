import type { ScrapeLogEntry, SessionState, StoredRow } from '../shared/types';

const DB_NAME = 'openscrape';
const DB_VERSION = 3;
const ROW_CHUNK = 500;
const STREAM_CHUNK = 1000;

let cachedDbPromise: Promise<IDBDatabase> | null = null;

export function idbReq<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

export function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

const req = idbReq;
const txDone = idbTxDone;

export function openDb(): Promise<IDBDatabase> {
  if (cachedDbPromise) return cachedDbPromise;

  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('sessions')) {
        db.createObjectStore('sessions', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('rows')) {
        const rows = db.createObjectStore('rows', { keyPath: ['sessionId', 'fingerprint'] });
        rows.createIndex('by_session', 'sessionId', { unique: false });
        rows.createIndex('by_session_page', ['sessionId', 'pageIndex'], { unique: false });
      }
      if (!db.objectStoreNames.contains('logs')) {
        const logs = db.createObjectStore('logs', { keyPath: 'id' });
        logs.createIndex('by_session', 'sessionId', { unique: false });
        logs.createIndex('by_session_ts', ['sessionId', 'ts'], { unique: false });
      }
      if (!db.objectStoreNames.contains('recipes')) {
        const recipes = db.createObjectStore('recipes', { keyPath: 'id' });
        recipes.createIndex('by_hostname', 'match.hostname', { unique: false });
        recipes.createIndex('by_updated', 'updatedAt', { unique: false });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        if (cachedDbPromise === promise) cachedDbPromise = null;
      };
      db.onclose = () => {
        if (cachedDbPromise === promise) cachedDbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      if (cachedDbPromise === promise) cachedDbPromise = null;
      reject(request.error ?? new Error('IndexedDB open failed'));
    };
    request.onblocked = () => {
      if (cachedDbPromise === promise) cachedDbPromise = null;
      reject(new Error('IndexedDB open blocked by another connection'));
    };
  });

  cachedDbPromise = promise;
  return promise;
}

export async function closeDb(): Promise<void> {
  const pending = cachedDbPromise;
  cachedDbPromise = null;
  if (!pending) return;
  try {
    const db = await pending;
    db.close();
  } catch {
    // ignore close errors
  }
}

export async function putSession(session: SessionState): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('sessions', 'readwrite');
  tx.objectStore('sessions').put(session);
  await txDone(tx);
}

export async function getSession(id: string): Promise<SessionState | null> {
  const db = await openDb();
  const tx = db.transaction('sessions', 'readonly');
  const value = await req(tx.objectStore('sessions').get(id));
  await txDone(tx);
  return (value as SessionState | undefined) ?? null;
}

export async function getAllSessions(): Promise<SessionState[]> {
  const db = await openDb();
  const tx = db.transaction('sessions', 'readonly');
  const value = await req(tx.objectStore('sessions').getAll());
  await txDone(tx);
  return (value as SessionState[]).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function addRowsChunk(rows: StoredRow[]): Promise<{ saved: number; duplicates: number; savedRows: StoredRow[] }> {
  if (rows.length === 0) return { saved: 0, duplicates: 0, savedRows: [] };
  const db = await openDb();
  const tx = db.transaction('rows', 'readwrite');
  const store = tx.objectStore('rows');
  let saved = 0;
  let duplicates = 0;
  const savedRows: StoredRow[] = [];

  for (const row of rows) {
    await new Promise<void>((resolve, reject) => {
      const r = store.add(row);
      r.onsuccess = () => {
        saved++;
        savedRows.push(row);
        resolve();
      };
      r.onerror = (event) => {
        const err = r.error;
        if (err && err.name === 'ConstraintError') {
          event.preventDefault();
          duplicates++;
          resolve();
          return;
        }
        reject(err ?? new Error('Failed to add row'));
      };
    });
  }

  try {
    await txDone(tx);
  } catch (e) {
    // Ignore abort caused by constraint in some implementations; counts are already tracked.
    if ((e as { name?: string } | null)?.name !== 'ConstraintError') {
      throw e;
    }
  }
  return { saved, duplicates, savedRows };
}

export async function addRows(rows: StoredRow[]): Promise<{ saved: number; duplicates: number; savedRows: StoredRow[] }> {
  let saved = 0;
  let duplicates = 0;
  const savedRows: StoredRow[] = [];
  for (let i = 0; i < rows.length; i += ROW_CHUNK) {
    const res = await addRowsChunk(rows.slice(i, i + ROW_CHUNK));
    saved += res.saved;
    duplicates += res.duplicates;
    savedRows.push(...res.savedRows);
  }
  return { saved, duplicates, savedRows };
}

export async function getSessionRows(sessionId: string, limit = 100): Promise<StoredRow[]> {
  const db = await openDb();
  const tx = db.transaction('rows', 'readonly');
  const index = tx.objectStore('rows').index('by_session_page');
  const rows: StoredRow[] = [];
  const range = IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]);

  await new Promise<void>((resolve, reject) => {
    const reqCursor = index.openCursor(range, 'prev');
    reqCursor.onsuccess = () => {
      const cursor = reqCursor.result;
      if (!cursor || rows.length >= limit) {
        resolve();
        return;
      }
      rows.push(cursor.value as StoredRow);
      cursor.continue();
    };
    reqCursor.onerror = () => reject(reqCursor.error ?? new Error('Cursor failed'));
  });

  await txDone(tx);
  return rows.reverse();
}

/**
 * Fetches a 1-indexed page of rows for a session in ascending page order
 * using a single IndexedDB cursor with `cursor.advance(offset)`.
 */
export async function getSessionRowsPage(
  sessionId: string,
  page: number,
  pageSize: number
): Promise<StoredRow[]> {
  const safePage = Math.max(1, Math.floor(Number.isFinite(page) ? page : 1));
  const safePageSize = Math.max(1, Math.floor(Number.isFinite(pageSize) ? pageSize : 500));
  const offset = (safePage - 1) * safePageSize;

  const db = await openDb();
  const tx = db.transaction('rows', 'readonly');
  const index = tx.objectStore('rows').index('by_session_page');
  const rows: StoredRow[] = [];
  const range = IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]);

  await new Promise<void>((resolve, reject) => {
    let advanced = offset === 0;
    const reqCursor = index.openCursor(range, 'next');
    reqCursor.onsuccess = () => {
      const cursor = reqCursor.result;
      if (!cursor || rows.length >= safePageSize) {
        resolve();
        return;
      }
      if (!advanced) {
        advanced = true;
        cursor.advance(offset);
        return;
      }
      rows.push(cursor.value as StoredRow);
      if (rows.length >= safePageSize) {
        resolve();
        return;
      }
      cursor.continue();
    };
    reqCursor.onerror = () => reject(reqCursor.error ?? new Error('Cursor failed'));
  });

  await txDone(tx);
  return rows;
}

export async function getAllSessionRows(sessionId: string): Promise<StoredRow[]> {
  const db = await openDb();
  const tx = db.transaction('rows', 'readonly');
  const index = tx.objectStore('rows').index('by_session');
  const rows = (await req(index.getAll(IDBKeyRange.only(sessionId)))) as StoredRow[];
  await txDone(tx);
  return rows;
}

/**
 * Streams rows for a session in ascending page order via a single readonly
 * transaction cursor, invoking a synchronous batch callback so large datasets
 * (20k-30k+ rows) can be formatted or indexed without materializing every row
 * in memory simultaneously.
 */
export async function iterateSessionRowsSync(
  sessionId: string,
  onChunk: (rows: StoredRow[]) => void,
  chunkSize = STREAM_CHUNK
): Promise<number> {
  const db = await openDb();
  const tx = db.transaction('rows', 'readonly');
  const index = tx.objectStore('rows').index('by_session_page');
  const range = IDBKeyRange.bound([sessionId, 0], [sessionId, Number.MAX_SAFE_INTEGER]);
  let total = 0;
  let batch: StoredRow[] = [];

  await new Promise<void>((resolve, reject) => {
    const reqCursor = index.openCursor(range, 'next');
    reqCursor.onsuccess = () => {
      const cursor = reqCursor.result;
      if (!cursor) {
        if (batch.length > 0) {
          onChunk(batch);
          batch = [];
        }
        resolve();
        return;
      }
      batch.push(cursor.value as StoredRow);
      total++;
      if (batch.length >= chunkSize) {
        onChunk(batch);
        batch = [];
      }
      cursor.continue();
    };
    reqCursor.onerror = () => reject(reqCursor.error ?? new Error('Cursor failed'));
  });

  await txDone(tx);
  return total;
}

/**
 * Async-safe chunked row iterator paginated by the unique primary key
 * (`[sessionId, fingerprint]`), allowing callers to `await` I/O (such as OPFS
 * writes) between batches without risking IndexedDB transaction auto-commit.
 */
export async function iterateSessionRows(
  sessionId: string,
  onChunk: (rows: StoredRow[]) => void | Promise<void>,
  chunkSize = STREAM_CHUNK
): Promise<number> {
  const db = await openDb();
  let total = 0;
  let lastFingerprint: string | null = null;

  while (true) {
    const range =
      lastFingerprint === null
        ? IDBKeyRange.bound([sessionId, ''], [sessionId, '\uffff'], false, false)
        : IDBKeyRange.bound([sessionId, lastFingerprint], [sessionId, '\uffff'], true, false);

    const batch: StoredRow[] = [];
    const tx = db.transaction('rows', 'readonly');
    const store = tx.objectStore('rows');

    await new Promise<void>((resolve, reject) => {
      const reqCursor = store.openCursor(range, 'next');
      reqCursor.onsuccess = () => {
        const cursor = reqCursor.result;
        if (!cursor || batch.length >= chunkSize) {
          resolve();
          return;
        }
        batch.push(cursor.value as StoredRow);
        cursor.continue();
      };
      reqCursor.onerror = () => reject(reqCursor.error ?? new Error('Cursor failed'));
    });

    await txDone(tx);
    if (batch.length === 0) break;

    lastFingerprint = batch[batch.length - 1].fingerprint;
    total += batch.length;
    await onChunk(batch);

    if (batch.length < chunkSize) break;
  }

  return total;
}

export async function putRows(rows: StoredRow[]): Promise<void> {
  if (rows.length === 0) return;
  const db = await openDb();
  const tx = db.transaction('rows', 'readwrite');
  const store = tx.objectStore('rows');
  for (const row of rows) store.put(row);
  await txDone(tx);
}

const rowSizeEncoder = new TextEncoder();

export async function deleteSessionRowsByFingerprints(
  sessionId: string,
  fingerprints: string[]
): Promise<{ deletedCount: number; deletedBytes: number }> {
  if (fingerprints.length === 0) return { deletedCount: 0, deletedBytes: 0 };
  const db = await openDb();
  const tx = db.transaction('rows', 'readwrite');
  const store = tx.objectStore('rows');
  let deletedCount = 0;
  let deletedBytes = 0;
  for (const fp of fingerprints) {
    const existing = (await req(store.get([sessionId, fp]))) as StoredRow | undefined;
    if (existing) {
      deletedCount++;
      try {
        deletedBytes += rowSizeEncoder.encode(JSON.stringify(existing)).byteLength;
      } catch {
        // ignore serialization error
      }
      store.delete([sessionId, fp]);
    }
  }
  await txDone(tx);
  return { deletedCount, deletedBytes };
}

export async function countSessionRows(sessionId: string): Promise<number> {
  const db = await openDb();
  const tx = db.transaction('rows', 'readonly');
  const index = tx.objectStore('rows').index('by_session');
  const count = await req(index.count(IDBKeyRange.only(sessionId)));
  await txDone(tx);
  return count;
}

export async function getStorageSummary(): Promise<{ sessions: number; rows: number; logs: number }> {
  const db = await openDb();
  const tx = db.transaction(['sessions', 'rows', 'logs'], 'readonly');
  const sessions = await req(tx.objectStore('sessions').count());
  const rows = await req(tx.objectStore('rows').count());
  const logs = await req(tx.objectStore('logs').count());
  await txDone(tx);
  return { sessions, rows, logs };
}

export async function addLogEntries(entries: ScrapeLogEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const db = await openDb();
  const tx = db.transaction('logs', 'readwrite');
  const store = tx.objectStore('logs');
  for (const entry of entries) store.put(entry);
  await txDone(tx);
}

export async function getSessionLogs(sessionId: string, limit = 2000): Promise<ScrapeLogEntry[]> {
  const db = await openDb();
  const tx = db.transaction('logs', 'readonly');
  const index = tx.objectStore('logs').index('by_session_ts');
  const rows: ScrapeLogEntry[] = [];
  const range = IDBKeyRange.bound([sessionId, ''], [sessionId, '\uffff']);

  await new Promise<void>((resolve, reject) => {
    const reqCursor = index.openCursor(range, 'next');
    reqCursor.onsuccess = () => {
      const cursor = reqCursor.result;
      if (!cursor || rows.length >= limit) {
        resolve();
        return;
      }
      rows.push(cursor.value as ScrapeLogEntry);
      cursor.continue();
    };
    reqCursor.onerror = () => reject(reqCursor.error ?? new Error('Cursor failed'));
  });

  await txDone(tx);
  return rows;
}

export async function clearSessionLogs(sessionId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('logs', 'readwrite');
  const index = tx.objectStore('logs').index('by_session');
  const keys = (await req(index.getAllKeys(IDBKeyRange.only(sessionId)))) as IDBValidKey[];
  for (const key of keys) tx.objectStore('logs').delete(key);
  await txDone(tx);
}

export async function deleteSession(sessionId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['sessions', 'rows', 'logs'], 'readwrite');
  const sessionsStore = tx.objectStore('sessions');
  const rowsStore = tx.objectStore('rows');
  const logsStore = tx.objectStore('logs');

  sessionsStore.delete(sessionId);

  const rowKeys = (await req(rowsStore.index('by_session').getAllKeys(IDBKeyRange.only(sessionId)))) as IDBValidKey[];
  for (const key of rowKeys) rowsStore.delete(key);

  const logKeys = (await req(logsStore.index('by_session').getAllKeys(IDBKeyRange.only(sessionId)))) as IDBValidKey[];
  for (const key of logKeys) logsStore.delete(key);

  await txDone(tx);
}

export async function clearAllData(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['sessions', 'rows', 'logs'], 'readwrite');
  tx.objectStore('sessions').clear();
  tx.objectStore('rows').clear();
  tx.objectStore('logs').clear();
  await txDone(tx);
}
