import type { BlockReasonCode, FieldDef, ScrapedRow } from '../shared/types';

const CLOUDFLARE_CHALLENGE_SELECTOR = '#cf-challenge-running, .cf-browser-verification, #challenge-form';
const CAPTCHA_TITLE_RE = /^(just a moment|attention required)/i;
const CAPTCHA_KEYWORD_TITLE_RE = /\b(cloudflare|captcha)\b/i;
const ACCESS_DENIED_TITLE_RE = /^(access denied|403 forbidden|forbidden)\b/i;
const RATE_LIMIT_TITLE_RE = /^(429|too many requests)\b/i;
const BOT_VERIFICATION_BODY_RE = /unusual traffic|verify you are human|are you a robot/;
const ACCESS_DENIED_BODY_RE = /access denied|403 forbidden/;
const RATE_LIMIT_BODY_RE = /too many requests|rate limit exceeded/;
const LOGIN_TITLE_RE = /\b(sign in|log in|login)\b/i;

const SHORT_BODY_THRESHOLD = 1500;
const BODY_SAMPLE_LIMIT = 3000;

function getNormalizedPageTitle(doc: Document): string {
  return (doc.title || '').trim().toLowerCase();
}

function getVisibleBodyText(doc: Document): string {
  const body = doc.body as HTMLElement | null;
  if (!body) return '';
  const raw =
    typeof body.innerText === 'string' && body.innerText.trim().length > 0
      ? body.innerText
      : body.textContent || '';
  return raw.trim().slice(0, BODY_SAMPLE_LIMIT).toLowerCase();
}

/**
 * Detects unambiguous anti-bot, CAPTCHA, access-denied, or rate-limit block pages
 * that should never be treated as valid scraped content even if a fallback `<title>`
 * or heading selector matched text on the page.
 */
export function detectHardBlockedReason(doc: Document = document): BlockReasonCode | undefined {
  const title = getNormalizedPageTitle(doc);
  const body = getVisibleBodyText(doc);

  if (doc.querySelector(CLOUDFLARE_CHALLENGE_SELECTOR)) {
    return 'captcha';
  }
  if (CAPTCHA_TITLE_RE.test(title) || CAPTCHA_KEYWORD_TITLE_RE.test(title)) {
    return 'captcha';
  }
  if (ACCESS_DENIED_TITLE_RE.test(title)) {
    return 'access_denied';
  }
  if (RATE_LIMIT_TITLE_RE.test(title)) {
    return 'rate_limit';
  }
  if (body.length < SHORT_BODY_THRESHOLD) {
    if (BOT_VERIFICATION_BODY_RE.test(body)) {
      return 'bot_verification';
    }
    if (ACCESS_DENIED_BODY_RE.test(body)) {
      return 'access_denied';
    }
    if (RATE_LIMIT_BODY_RE.test(body)) {
      return 'rate_limit';
    }
  }
  return undefined;
}

function isLoginWallDocument(doc: Document, allowShortBodyHeuristic: boolean): boolean {
  const hasPasswordInput = doc.querySelector('input[type="password"]') !== null;
  if (!hasPasswordInput) return false;

  const title = getNormalizedPageTitle(doc);
  if (LOGIN_TITLE_RE.test(title)) return true;

  if (!allowShortBodyHeuristic) return false;
  const body = getVisibleBodyText(doc);
  return body.length < SHORT_BODY_THRESHOLD;
}

/**
 * List-page block detector. Skips inspection when repeating items were already
 * extracted (`extractedCount > 0`) to avoid false positives on valid listings
 * containing login modals or footer forms.
 */
export function detectBlockedReason(
  doc: Document = document,
  extractedCount = 0
): BlockReasonCode | undefined {
  if (extractedCount > 0) return undefined;

  const hardBlock = detectHardBlockedReason(doc);
  if (hardBlock) return hardBlock;

  if (isLoginWallDocument(doc, true)) {
    return 'login_wall';
  }
  return undefined;
}

function isNonMetadataDetailField(field: FieldDef): boolean {
  const sel = field.selector || '';
  return sel !== 'title' && !sel.startsWith('meta[') && !sel.startsWith('link[');
}

function isArticleBodyField(field: FieldDef): boolean {
  return field.source === 'article-body' || field.selector === '@article-body';
}

/**
 * Returns true when detail-field suggestion found meaningful structured content
 * (e.g. an article body or multiple non-metadata fields), rather than only a
 * fallback `<title>` or `<meta>` tag that even a login/challenge page has.
 */
export function hasSubstantialDetailFields(fields: FieldDef[]): boolean {
  if (fields.some(isArticleBodyField)) return true;
  const nonMetaCount = fields.filter(isNonMetadataDetailField).length;
  return nonMetaCount >= 2;
}

/**
 * Returns true when detail-page extraction populated meaningful structured content
 * rather than matching only a fallback `<title>`/`<meta>` tag on a blocked page.
 */
export function hasSubstantialDetailRow(fields: FieldDef[], row: ScrapedRow): boolean {
  const populated = fields.filter((field) => String(row[field.id] ?? '').trim().length > 0);
  if (populated.length === 0) return false;
  if (populated.some(isArticleBodyField)) return true;

  const nonMetaPopulated = populated.filter(isNonMetadataDetailField);
  return nonMetaPopulated.length >= 2 || (fields.length === 1 && nonMetaPopulated.length === 1);
}

/**
 * Detail-page block detector used during both detail-field sampling and
 * detail-page extraction:
 * - Always reports hard blocks (CAPTCHA, 403, 429, bot checks) and explicit
 *   login-title walls regardless of fallback `<title>`/`<h1>` matches.
 * - Uses the short-body password-input login heuristic only when substantial
 *   detail content was not found, avoiding false positives on compact detail
 *   pages that include a header/modal sign-in form.
 */
export function detectDetailBlockedReason(
  doc: Document = document,
  hasSubstantialContent = false
): BlockReasonCode | undefined {
  const hardBlock = detectHardBlockedReason(doc);
  if (hardBlock) return hardBlock;

  if (isLoginWallDocument(doc, !hasSubstantialContent)) {
    return 'login_wall';
  }
  return undefined;
}
