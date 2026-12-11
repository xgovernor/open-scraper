import { Readability } from '@mozilla/readability';
import { normalizeText } from './normalize';

export interface ReadabilityArticle {
  title: string;
  byline: string;
  excerpt: string;
  textContent: string;
  length: number;
}

/**
 * Runs Mozilla Readability on a cloned document so the live page DOM is never mutated.
 */
export function extractReadabilityArticle(doc: Document): ReadabilityArticle | null {
  try {
    if (!doc?.documentElement || !doc.body) return null;
    const cloned = doc.cloneNode(true) as Document;
    const reader = new Readability(cloned, { charThreshold: 120 });
    const parsed = reader.parse();
    if (!parsed) return null;

    const textContent = (parsed.textContent || '')
      .split(/\n{2,}/)
      .map((line) => normalizeText(line))
      .filter(Boolean)
      .join('\n');
    if (textContent.length < 60) return null;

    return {
      title: normalizeText(parsed.title),
      byline: normalizeText(parsed.byline),
      excerpt: normalizeText(parsed.excerpt),
      textContent,
      length: textContent.length
    };
  } catch {
    return null;
  }
}

/**
 * Produces compact, clean page text suitable for local on-device AI schema fallback.
 */
export function compactPageTextForAi(doc: Document, maxChars = 6000): string {
  const article = extractReadabilityArticle(doc);
  if (article && article.textContent.length >= 120) {
    const header = [article.title, article.byline].filter(Boolean).join('\n');
    const combined = header ? `${header}\n\n${article.textContent}` : article.textContent;
    return combined.slice(0, maxChars);
  }

  const body = doc.body;
  if (!body) return '';
  const clone = body.cloneNode(true) as Element;
  for (const noise of Array.from(clone.querySelectorAll('script, style, noscript, svg, template'))) {
    noise.remove();
  }
  const clean = normalizeText(clone.textContent);
  return clean.slice(0, maxChars);
}
