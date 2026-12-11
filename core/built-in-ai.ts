import type { FieldDef, ScrapedRow } from '../shared/types';

export type BuiltInAiAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable';

interface DownloadProgressEvent {
  loaded?: number;
  total?: number;
}

interface LanguageModelExpectedSpec {
  type: 'text';
  languages?: string[];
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

const LANGUAGE_MODEL_IO_OPTIONS: {
  expectedInputs: LanguageModelExpectedSpec[];
  expectedOutputs: LanguageModelExpectedSpec[];
} = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }]
};

function getLanguageModelApi(): ChromeLanguageModelApi | null {
  const g = globalThis as unknown as {
    LanguageModel?: ChromeLanguageModelApi;
    ai?: { languageModel?: ChromeLanguageModelApi };
  };
  return g.LanguageModel ?? g.ai?.languageModel ?? null;
}

export async function probeBuiltInAiAvailability(): Promise<BuiltInAiAvailability> {
  const api = getLanguageModelApi();
  if (!api?.create) return 'unavailable';
  if (typeof api.availability !== 'function') return 'available';
  try {
    const status = String(await api.availability(LANGUAGE_MODEL_IO_OPTIONS)).toLowerCase();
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
  onProgress?: (percent: number) => void
): Promise<BuiltInAiAvailability> {
  const api = getLanguageModelApi();
  if (!api?.create) return 'unavailable';
  let session: { destroy?: () => void } | null = null;
  try {
    session = await api.create({
      ...LANGUAGE_MODEL_IO_OPTIONS,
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
    return await probeBuiltInAiAvailability();
  } catch {
    return await probeBuiltInAiAvailability();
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
  timeoutMs = 15000
): Promise<ScrapedRow> {
  if (!compactText.trim() || missingFields.length === 0) return {};
  const api = getLanguageModelApi();
  if (!api?.create) return {};

  const avail = await probeBuiltInAiAvailability();
  if (avail !== 'available') return {};

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(3000, timeoutMs));
  let session: Awaited<ReturnType<NonNullable<ChromeLanguageModelApi['create']>>> | null = null;

  try {
    session = await api.create({
      ...LANGUAGE_MODEL_IO_OPTIONS,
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
