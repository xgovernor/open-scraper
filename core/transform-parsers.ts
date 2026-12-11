import type { CountryCode } from 'libphonenumber-js';
import type { FieldDef, PhoneOutputFormat } from '../shared/types';

type PhoneModule = typeof import('libphonenumber-js');
type ChronoModule = typeof import('chrono-node');

let phoneMod: PhoneModule | null = null;
let phonePromise: Promise<PhoneModule | null> | null = null;

let chronoMod: ChronoModule | null = null;
let chronoPromise: Promise<ChronoModule | null> | null = null;

const listeners = new Set<() => void>();

function notifyLoaded(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeTransformParsersLoaded(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isPhoneParserLoaded(): boolean {
  return phoneMod !== null;
}

export function isDateParserLoaded(): boolean {
  return chronoMod !== null;
}

export async function loadPhoneParser(): Promise<boolean> {
  if (phoneMod) return true;
  if (!phonePromise) {
    phonePromise = import('libphonenumber-js')
      .then((m) => {
        phoneMod = m;
        notifyLoaded();
        return m;
      })
      .catch(() => null);
  }
  const loaded = await phonePromise;
  return loaded !== null;
}

export async function loadDateParser(): Promise<boolean> {
  if (chronoMod) return true;
  if (!chronoPromise) {
    chronoPromise = import('chrono-node')
      .then((m) => {
        chronoMod = m;
        notifyLoaded();
        return m;
      })
      .catch(() => null);
  }
  const loaded = await chronoPromise;
  return loaded !== null;
}

export async function ensureTransformParsersLoaded(fields: FieldDef[]): Promise<void> {
  const needsPhone = fields.some((f) => f.transforms?.some((t) => t.type === 'phone'));
  const needsDate = fields.some((f) => f.transforms?.some((t) => t.type === 'date-iso'));
  const tasks: Promise<unknown>[] = [];
  if (needsPhone && !phoneMod) tasks.push(loadPhoneParser());
  if (needsDate && !chronoMod) tasks.push(loadDateParser());
  if (tasks.length > 0) await Promise.all(tasks);
}

function formatParsedPhone(
  parsed: ReturnType<PhoneModule['parsePhoneNumberFromString']>,
  format: PhoneOutputFormat
): string {
  if (!parsed) return '';
  switch (format) {
    case 'international':
      return parsed.formatInternational();
    case 'national':
      return parsed.formatNational();
    case 'e164':
    default:
      return parsed.format('E.164');
  }
}

/**
 * Synchronous phone extraction & formatting backed by lazy-loaded
 * `libphonenumber-js`. Triggers background loading if not yet ready and falls
 * back gracefully until loaded.
 */
export function parsePhoneValueSync(
  raw: string,
  country?: string,
  format: PhoneOutputFormat = 'e164'
): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';

  if (!phoneMod) {
    void loadPhoneParser();
    // Lightweight fallback while dynamic chunk loads
    const match = trimmed.match(/(?:\+?\d[\d\s().-]{6,}\d)/);
    return match ? match[0].trim() : '';
  }

  const defaultCountry = country && country.trim() ? (country.trim().toUpperCase() as CountryCode) : undefined;

  try {
    const direct = phoneMod.parsePhoneNumberFromString(trimmed, defaultCountry);
    if (direct && direct.isPossible()) {
      return formatParsedPhone(direct, format);
    }
  } catch {
    // try scanning embedded numbers in text
  }

  try {
    const found = phoneMod.findPhoneNumbersInText(trimmed, defaultCountry);
    if (found.length > 0 && found[0].number) {
      return formatParsedPhone(found[0].number, format);
    }
  } catch {
    // ignore parse errors
  }

  return '';
}

/**
 * Synchronous natural-language date fallback powered by lazy-loaded
 * `chrono-node`. Returns ISO `YYYY-MM-DD` for date-only expressions or full ISO
 * string when a time component is explicitly present.
 */
export function parseNaturalDateSync(raw: string, referenceDate?: Date): string | null {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;

  if (!chronoMod) {
    void loadDateParser();
    return null;
  }

  try {
    const results = chronoMod.parse(trimmed, referenceDate);
    if (!results || results.length === 0) return null;
    const first = results[0];
    const date = first.start.date();
    if (!Number.isFinite(date.getTime())) return null;
    const hasExplicitTime = first.start.isCertain('hour');
    if (!hasExplicitTime) {
      const y = String(date.getFullYear()).padStart(4, '0');
      const m = String(date.getMonth() + 1).padStart(2, '0');
      const d = String(date.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    return date.toISOString();
  } catch {
    return null;
  }
}
