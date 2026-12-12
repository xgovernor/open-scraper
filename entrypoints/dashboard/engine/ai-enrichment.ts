import { extractMissingFieldsWithBuiltInAi } from '../../../core/built-in-ai';
import type { ExtensionSettings, FieldDef, ScrapedRow } from '../../../shared/types';

/**
 * Populates missing detail columns on a row using Chrome Built-in AI (`LanguageModel`
 * Gemini Nano) only when explicitly enabled in settings (`enableBuiltInAiFallback`).
 */
export async function enrichDetailRowWithAiIfNeeded(
  settings: ExtensionSettings,
  fields: FieldDef[],
  row: ScrapedRow,
  compactText: string | undefined,
  pageUrl: string,
  timeoutMs: number
): Promise<ScrapedRow> {
  if (!settings.enableBuiltInAiFallback) return row;
  if (!compactText || !compactText.trim()) return row;

  const missingFields = fields.filter((f) => {
    if (f.source === 'article-body') return false;
    return !String(row[f.id] ?? '').trim();
  });
  if (missingFields.length === 0) return row;

  const filled = await extractMissingFieldsWithBuiltInAi(
    compactText,
    missingFields,
    pageUrl,
    timeoutMs,
    {
      inputLanguage: settings.aiInputLanguage,
      outputLanguage: settings.aiOutputLanguage
    }
  );
  if (Object.keys(filled).length === 0) return row;

  return { ...row, ...filled };
}
