// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  detectBlockedReason,
  detectDetailBlockedReason,
  hasSubstantialDetailFields,
  hasSubstantialDetailRow
} from '../core/blocked';
import { extractDetailRecord, suggestDetailFields } from '../core/detail';
import type { FieldDef } from '../shared/types';

function parseHtml(title: string, body: string): Document {
  return new DOMParser().parseFromString(
    `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`,
    'text/html'
  );
}

describe('block detection', () => {
  it('skips list-page block checks when repeating rows were extracted', () => {
    const doc = parseHtml('Sign In', '<form><input type="password" /></form>');
    expect(detectBlockedReason(doc, 0)).toBe('login_wall');
    expect(detectBlockedReason(doc, 5)).toBeUndefined();
  });

  it('detects Cloudflare CAPTCHA on detail pages even when fallback title field is suggested', () => {
    const doc = parseHtml(
      'Just a moment...',
      '<div id="cf-challenge-running">Checking your browser before accessing the site.</div>'
    );
    const fields = suggestDetailFields(doc, 24);
    expect(fields.length).toBeGreaterThan(0);
    expect(hasSubstantialDetailFields(fields)).toBe(false);
    expect(detectDetailBlockedReason(doc, hasSubstantialDetailFields(fields))).toBe('captcha');
  });

  it('detects 403, 429, and bot-verification blocks during detail extraction even if title matched', () => {
    const fields: FieldDef[] = [{ id: 'title', name: 'Title', kind: 'text', selector: 'title' }];

    const forbidden = parseHtml('403 Forbidden', '<h1>Access Denied</h1><p>You do not have permission.</p>');
    const forbiddenRow = extractDetailRecord(forbidden, fields);
    expect(forbiddenRow.title).toBe('403 Forbidden');
    expect(detectDetailBlockedReason(forbidden, hasSubstantialDetailRow(fields, forbiddenRow))).toBe('access_denied');

    const rateLimited = parseHtml('429 Too Many Requests', '<p>Rate limit exceeded. Please try later.</p>');
    const rateRow = extractDetailRecord(rateLimited, fields);
    expect(detectDetailBlockedReason(rateLimited, hasSubstantialDetailRow(fields, rateRow))).toBe('rate_limit');

    const botCheck = parseHtml('Security Check', '<p>Our systems have detected unusual traffic. Verify you are human.</p>');
    const botRow = extractDetailRecord(botCheck, fields);
    expect(detectDetailBlockedReason(botCheck, hasSubstantialDetailRow(fields, botRow))).toBe('bot_verification');
  });

  it('detects login walls during detail sampling and extraction', () => {
    const loginByTitle = parseHtml(
      'Sign In - Portal',
      '<main><h1>Sign in to continue</h1><form><input type="email" /><input type="password" /></form></main>'
    );
    const fields = suggestDetailFields(loginByTitle, 24);
    expect(detectDetailBlockedReason(loginByTitle, hasSubstantialDetailFields(fields))).toBe('login_wall');

    const genericLoginWall = parseHtml(
      'Member Portal',
      '<main><h1>Members Only</h1><form><input type="password" /></form></main>'
    );
    const genericFields = suggestDetailFields(genericLoginWall, 24);
    expect(detectDetailBlockedReason(genericLoginWall, hasSubstantialDetailFields(genericFields))).toBe('login_wall');
  });

  it('does not falsely flag compact legitimate detail pages that contain a header login modal', () => {
    const doc = parseHtml(
      'Widget Pro - Store',
      `
        <div class="login-modal"><input type="password" name="pw" /></div>
        <article class="product">
          <h1 itemprop="name">Widget Pro</h1>
          <span itemprop="author">Acme Labs</span>
          <p itemprop="description">Compact precision widget with stainless housing and 2-year warranty.</p>
          <div class="article-body">
            <p>First detailed paragraph describing the Widget Pro specifications, materials, and durability tests.</p>
            <p>Second detailed paragraph describing installation steps, power requirements, and compatibility notes.</p>
          </div>
        </article>
      `
    );

    const fields = suggestDetailFields(doc, 24);
    expect(hasSubstantialDetailFields(fields)).toBe(true);
    expect(detectDetailBlockedReason(doc, hasSubstantialDetailFields(fields))).toBeUndefined();

    const row = extractDetailRecord(doc, fields);
    expect(hasSubstantialDetailRow(fields, row)).toBe(true);
    expect(detectDetailBlockedReason(doc, hasSubstantialDetailRow(fields, row))).toBeUndefined();
  });
});
