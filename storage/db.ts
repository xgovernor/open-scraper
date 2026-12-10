import type { ScrapeLogEntry, SessionState, StoredRow } from '../shared/types';

const DB_NAME = 'openscrape';
const DB_VERSION = 2;
const ROW_CHUNK = 500;

function req<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export async function openDb(): Promise<IDBDatabase> {
  const request = indexedDB.open(DB_NAME, DB_VERSION);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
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
  };
  return await req(request);
}

export async function putSession(session: SessionState): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('sessions', 'readwrite');
  tx.objectStore('sessions').put(session);
  await txDone(tx);
  db.close();
}

export async function getSession(id: string): Promise<SessionState | null> {
  const db = await openDb();
  const tx = db.transaction('sessions', 'readonly');
  const value = await req(tx.objectStore('sessions').get(id));
  await txDone(tx);
  db.close();
  return (value as SessionState | undefined) ?? null;
}

export async function getAllSessions(): Promise<SessionState[]> {
  const db = await openDb();
  const tx = db.transaction('sessions', 'readonly');
  const value = await req(tx.objectStore('sessions').getAll());
  await txDone(tx);
  db.close();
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
    // ignore abort caused by constraint in some impls; counts already tracked
    if ((e as { name?: string } | null)?.name !== 'ConstraintError') {
      db.close();
      throw e;
    }
  }
  db.close();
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
  db.close();
  return rows.reverse();
}

export async function getAllSessionRows(sessionId: string): Promise<StoredRow[]> {
  const db = await openDb();
  const tx = db.transaction('rows', 'readonly');
  const index = tx.objectStore('rows').index('by_session');
  const rows = (await req(index.getAll(IDBKeyRange.only(sessionId)))) as StoredRow[];
  await txDone(tx);
  db.close();
  return rows;
}

export async function putRows(rows: StoredRow[]): Promise<void> {
  if (rows.length === 0) return;
  const db = await openDb();
  const tx = db.transaction('rows', 'readwrite');
  const store = tx.objectStore('rows');
  for (const row of rows) store.put(row);
  await txDone(tx);
  db.close();
}

export async function countSessionRows(sessionId: string): Promise<number> {
  const db = await openDb();
  const tx = db.transaction('rows', 'readonly');
  const index = tx.objectStore('rows').index('by_session');
  const count = await req(index.count(IDBKeyRange.only(sessionId)));
  await txDone(tx);
  db.close();
  return count;
}

export async function getStorageSummary(): Promise<{ sessions: number; rows: number; logs: number }> {
  const db = await openDb();
  const tx = db.transaction(['sessions', 'rows', 'logs'], 'readonly');
  const sessions = await req(tx.objectStore('sessions').count());
  const rows = await req(tx.objectStore('rows').count());
  const logs = await req(tx.objectStore('logs').count());
  await txDone(tx);
  db.close();
  return { sessions, rows, logs };
}

export async function addLogEntries(entries: ScrapeLogEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const db = await openDb();
  const tx = db.transaction('logs', 'readwrite');
  const store = tx.objectStore('logs');
  for (const entry of entries) store.put(entry);
  await txDone(tx);
  db.close();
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
  db.close();
  return rows;
}

export async function clearSessionLogs(sessionId: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('logs', 'readwrite');
  const index = tx.objectStore('logs').index('by_session');
  const keys = (await req(index.getAllKeys(IDBKeyRange.only(sessionId)))) as IDBValidKey[];
  for (const key of keys) tx.objectStore('logs').delete(key);
  await txDone(tx);
  db.close();
}

export async function clearAllData(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['sessions', 'rows', 'logs'], 'readwrite');
  tx.objectStore('sessions').clear();
  tx.objectStore('rows').clear();
  tx.objectStore('logs').clear();
  await txDone(tx);
  db.close();
}
