import { AI_LANGUAGES, type AiLanguage, type FieldDef, type ScrapedRow } from '../shared/types';

export type BuiltInAiAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

interface DownloadProgressEvent {
  loaded?: number;
  total?: number;
}

interface LanguageModelExpectedSpec {
  type: 'text';
  languages?: AiLanguage[];
}

interface ChromeLanguageModelApi {
  availability?: (opts?: {
    expectedInputs?: LanguageModelExpectedSpec[];
    expectedOutputs?: LanguageModelExpectedSpec[];
  }) => Promise<string>;
  create?: (opts?: {
    signal?: AbortSignal;
    systemPrompt?: string;
    initialPrompts?: Array<{ role: string; content: string }>;
    expectedInputs?: LanguageModelExpectedSpec[];
    expectedOutputs?: LanguageModelExpectedSpec[];
    monitor?: (monitor: EventTarget) => void;
  }) => Promise<{
    prompt: (
      input: string,
      opts?: { responseConstraint?: unknown; signal?: AbortSignal }
    ) => Promise<string>;
    destroy?: () => void;
  }>;
}

export interface BuiltInAiLanguageOptions {
  inputLanguage?: AiLanguage;
  outputLanguage?: AiLanguage;
}

const VALID_AI_LANGUAGE_SET = new Set<string>(AI_LANGUAGES);

export function normalizeAiLanguage(code?: string): AiLanguage {
  if (code && VALID_AI_LANGUAGE_SET.has(code)) return code as AiLanguage;
  return 'en';
}

export function buildLanguageModelIoOptions(opts?: BuiltInAiLanguageOptions): {
  expectedInputs: LanguageModelExpectedSpec[];
  expectedOutputs: LanguageModelExpectedSpec[];
} {
  const inputLang = normalizeAiLanguage(opts?.inputLanguage);
  const outputLang = normalizeAiLanguage(opts?.outputLanguage);
  return {
    expectedInputs: [{ type: 'text', languages: [inputLang] }],
    expectedOutputs: [{ type: 'text', languages: [outputLang] }]
  };
}

function getLanguageModelApi(): ChromeLanguageModelApi | null {
  const g = globalThis as unknown as {
    LanguageModel?: ChromeLanguageModelApi;
    ai?: { languageModel?: ChromeLanguageModelApi };
  };
  return g.LanguageModel ?? g.ai?.languageModel ?? null;
}

export async function probeBuiltInAiAvailability(
  langOpts?: BuiltInAiLanguageOptions
): Promise<BuiltInAiAvailability> {
  const api = getLanguageModelApi();
  if (!api?.create) return 'unavailable';
  if (typeof api.availability !== 'function') return 'available';
  try {
    const status = String(await api.availability(buildLanguageModelIoOptions(langOpts))).toLowerCase();
    if (status === 'available' || status === 'readily') return 'available';
    if (status === 'downloadable' || status === 'after-download') return 'downloadable';
    if (status === 'downloading') return 'downloading';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/**
 * Triggers Chrome Gemini Nano download from an explicit user click gesture,
 * reporting percentage progress (`0..100`) while the model initializes.
 */
export async function downloadBuiltInAiModel(
  onProgress?: (percent: number) => void,
  langOpts?: BuiltInAiLanguageOptions
): Promise<BuiltInAiAvailability> {
  const api = getLanguageModelApi();
  if (!api?.create) return 'unavailable';
  const ioOptions = buildLanguageModelIoOptions(langOpts);
  let session: { destroy?: () => void } | null = null;
  try {
    session = await api.create({
      ...ioOptions,
      monitor(m: EventTarget) {
        m.addEventListener('downloadprogress', (evt) => {
          const ev = evt as unknown as DownloadProgressEvent;
          if (typeof ev.loaded === 'number') {
            const pct =
              typeof ev.total === 'number' && ev.total > 0
                ? Math.round((ev.loaded / ev.total) * 100)
                : ev.loaded <= 1
                  ? Math.round(ev.loaded * 100)
                  : Math.round(ev.loaded);
            onProgress?.(Math.max(0, Math.min(100, pct)));
          }
        });
      }
    });
    onProgress?.(100);
    return await probeBuiltInAiAvailability(langOpts);
  } catch {
    return await probeBuiltInAiAvailability(langOpts);
  } finally {
    try {
      session?.destroy?.();
    } catch {
      // ignore destroy errors
    }
  }
}

function buildFieldSchema(missingFields: FieldDef[]): Record<string, unknown> {
  const properties: Record<string, { type: string; description: string }> = {};
  for (const f of missingFields) {
    properties[f.id] = {
      type: 'string',
      description: `Extract "${f.name}" (${f.kind}) from the page text, or return "" if absent.`
    };
  }
  return {
    type: 'object',
    properties,
    additionalProperties: false
  };
}

/**
 * Local-only Gemini Nano fallback (`LanguageModel`) that populates missing detail
 * fields from cleaned Readability page text using JSON Schema constraints.
 * Returns `{}` cleanly on Firefox or when Chrome Built-in AI is unavailable.
 */
export async function extractMissingFieldsWithBuiltInAi(
  compactText: string,
  missingFields: FieldDef[],
  pageUrl: string,
  timeoutMs = 15000,
  langOpts?: BuiltInAiLanguageOptions
): Promise<ScrapedRow> {
  if (!compactText.trim() || missingFields.length === 0) return {};
  const api = getLanguageModelApi();
  if (!api?.create) return {};

  const avail = await probeBuiltInAiAvailability(langOpts);
  if (avail !== 'available') return {};

  const ioOptions = buildLanguageModelIoOptions(langOpts);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(3000, timeoutMs));
  let session: Awaited<ReturnType<NonNullable<ChromeLanguageModelApi['create']>>> | null = null;

  try {
    session = await api.create({
      ...ioOptions,
      signal: controller.signal,
      initialPrompts: [
        {
          role: 'system',
          content:
            'Extract requested structured fields strictly from the provided webpage text. Return empty string "" when a field is missing. Never fabricate data.'
        }
      ]
    });

    const fieldList = missingFields.map((f) => `- ${f.id}: ${f.name}`).join('\n');
    const prompt = [
      `Page URL: ${pageUrl}`,
      `Requested fields:\n${fieldList}`,
      `Text:\n${compactText.slice(0, 6000)}`
    ].join('\n\n');

    const raw = await session.prompt(prompt, {
      responseConstraint: buildFieldSchema(missingFields),
      signal: controller.signal
    });

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: ScrapedRow = {};
    for (const f of missingFields) {
      const val = parsed?.[f.id];
      if (typeof val === 'string' && val.trim()) {
        out[f.id] = val.trim();
      }
    }
    return out;
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
    try {
      session?.destroy?.();
    } catch {
      // ignore destroy errors
    }
  }
}

export interface EnrichColumnOptions extends BuiltInAiLanguageOptions {
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number) => void;
}

/**
 * Enriches an array of cell values into derived text outputs using on-device
 * Chrome Built-in AI (`LanguageModel`). Reuses a single session for throughput,
 * supports cancellation via `AbortSignal`, and always passes explicit input and
 * output languages from `[de, en, es, fr, ja]`.
 */
export async function enrichColumnValuesWithBuiltInAi(
  values: string[],
  instruction: string,
  options: EnrichColumnOptions = {}
): Promise<string[]> {
  const cleanInstruction = instruction.trim();
  if (!cleanInstruction) {
    throw new Error('AI instruction is required');
  }
  const api = getLanguageModelApi();
  if (!api?.create) {
    throw new Error('Chrome Built-in AI is unavailable in this browser');
  }
  const avail = await probeBuiltInAiAvailability(options);
  if (avail !== 'available') {
    throw new Error(`Chrome Built-in AI model is currently ${avail}`);
  }

  const ioOptions = buildLanguageModelIoOptions(options);
  const outputLang = normalizeAiLanguage(options.outputLanguage);
  const results = new Array<string>(values.length).fill('');
  let session: Awaited<ReturnType<NonNullable<ChromeLanguageModelApi['create']>>> | null = null;

  try {
    session = await api.create({
      ...ioOptions,
      signal: options.signal,
      initialPrompts: [
        {
          role: 'system',
          content: `You transform individual spreadsheet cells according to the user's instruction. Reply in language "${outputLang}" with ONLY the transformed cell value—no quotes, no bullet points, no preamble, and no explanations.`
        }
      ]
    });

    const total = values.length;
    options.onProgress?.(0, total);
    for (let i = 0; i < total; i++) {
      if (options.signal?.aborted) break;
      const cell = String(values[i] ?? '').trim();
      if (!cell) {
        results[i] = '';
        options.onProgress?.(i + 1, total);
        continue;
      }
      try {
        const prompt = `Instruction: ${cleanInstruction}\nInput cell:\n${cell.slice(0, 2000)}`;
        const reply = await session.prompt(prompt, { signal: options.signal });
        results[i] = String(reply ?? '').trim().replace(/^["']|["']$/g, '').trim();
      } catch (err) {
        if (options.signal?.aborted) break;
        results[i] = '';
        console.warn('[OpenScrape] AI enrich row failed', err);
      }
      options.onProgress?.(i + 1, total);
    }
    return results;
  } finally {
    try {
      session?.destroy?.();
    } catch {
      // ignore destroy errors
    }
  }
}
