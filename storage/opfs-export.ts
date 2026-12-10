import { downloadBlob } from './export';

function isOpfsAvailable(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
}

export async function appendTextFile(name: string, text: string): Promise<void> {
  if (!isOpfsAvailable() || !text) return;
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(name, { create: true });
  const file = await handle.getFile();
  const writable = await handle.createWritable({ keepExistingData: true });
  try {
    await writable.seek(file.size);
    await writable.write(text);
  } finally {
    await writable.close();
  }
}

export async function getOpfsFile(name: string): Promise<File | null> {
  if (!isOpfsAvailable()) return null;
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(name);
    return await handle.getFile();
  } catch {
    return null;
  }
}

export async function hasOpfsFile(name: string): Promise<boolean> {
  const file = await getOpfsFile(name);
  return file !== null;
}

export async function readTextFile(name: string): Promise<string | null> {
  const file = await getOpfsFile(name);
  if (!file) return null;
  try {
    return await file.text();
  } catch {
    return null;
  }
}

export async function clearFile(name: string): Promise<void> {
  if (!isOpfsAvailable()) return;
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write('');
    } finally {
      await writable.close();
    }
  } catch {
    // ignore
  }
}

export async function deleteFile(name: string): Promise<void> {
  if (!isOpfsAvailable()) return;
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(name);
  } catch {
    // ignore missing file
  }
}

export async function deleteFilesByPrefix(prefix: string): Promise<void> {
  if (!isOpfsAvailable()) return;
  try {
    const root = (await navigator.storage.getDirectory()) as FileSystemDirectoryHandle & {
      keys?: () => AsyncIterable<string>;
    };
    if (typeof root.keys !== 'function') return;
    const names: string[] = [];
    for await (const name of root.keys()) {
      if (name.startsWith(prefix)) names.push(name);
    }
    for (const name of names) {
      await root.removeEntry(name).catch(() => {});
    }
  } catch {
    // ignore
  }
}

/**
 * Triggers a zero-copy download backed directly by the OPFS File handle
 * rather than reading the entire file into a JS string.
 */
export async function downloadOpfsFile(name: string, downloadName: string, type: string): Promise<boolean> {
  const file = await getOpfsFile(name);
  if (!file || file.size === 0) return false;
  const blob = type ? file.slice(0, file.size, type) : file;
  downloadBlob(downloadName, blob);
  return true;
}
