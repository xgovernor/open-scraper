import { describe, expect, it } from 'vitest';
import { DEFAULT_EXTENSION_SETTINGS } from '../shared/types';
import { isSafeHttpUrl, sanitizeExtensionSettings } from '../shared/validate';

describe('sanitizeExtensionSettings', () => {
  it('returns defaults for null, undefined, or malformed input', () => {
    expect(sanitizeExtensionSettings(null)).toEqual(DEFAULT_EXTENSION_SETTINGS);
    expect(sanitizeExtensionSettings(undefined)).toEqual(DEFAULT_EXTENSION_SETTINGS);
    expect(sanitizeExtensionSettings('invalid')).toEqual(DEFAULT_EXTENSION_SETTINGS);
  });

  it('clamps numeric fields and preserves valid performance toggles', () => {
    const res = sanitizeExtensionSettings({
      language: 'bn',
      theme: 'dark',
      defaultConcurrency: 99,
      blockHeavyAssets: false,
      enableFastFetch: false,
      defaultTimeoutMs: 250,
      defaultDelayMs: -50,
      defaultMaxRetries: 42,
      csvDelimiter: ';'
    });

    expect(res.language).toBe('bn');
    expect(res.theme).toBe('dark');
    expect(res.defaultConcurrency).toBe(5);
    expect(res.blockHeavyAssets).toBe(false);
    expect(res.enableFastFetch).toBe(false);
    expect(res.defaultTimeoutMs).toBe(1000);
    expect(res.defaultDelayMs).toBe(0);
    expect(res.defaultMaxRetries).toBe(10);
    expect(res.csvDelimiter).toBe(';');
  });

  it('falls back to defaults on invalid enum values and low concurrency', () => {
    const res = sanitizeExtensionSettings({
      language: 'fr',
      theme: 'neon',
      csvDelimiter: '|',
      defaultConcurrency: 0,
      blockHeavyAssets: 'yes',
      enableFastFetch: null
    });

    expect(res.language).toBe('auto');
    expect(res.theme).toBe('light');
    expect(res.csvDelimiter).toBe(',');
    expect(res.defaultConcurrency).toBe(1);
    expect(res.blockHeavyAssets).toBe(true);
    expect(res.enableFastFetch).toBe(true);
    expect(res.enableBuiltInAiFallback).toBe(false);

    const enabled = sanitizeExtensionSettings({ enableBuiltInAiFallback: true });
    expect(enabled.enableBuiltInAiFallback).toBe(true);
  });

  it('validates aiInputLanguage, aiOutputLanguage, gridPageSize, and csvFormulaGuard', () => {
    const valid = sanitizeExtensionSettings({
      aiInputLanguage: 'es',
      aiOutputLanguage: 'ja',
      gridPageSize: 1000,
      csvFormulaGuard: true
    });
    expect(valid.aiInputLanguage).toBe('es');
    expect(valid.aiOutputLanguage).toBe('ja');
    expect(valid.gridPageSize).toBe(1000);
    expect(valid.csvFormulaGuard).toBe(true);

    const invalid = sanitizeExtensionSettings({
      aiInputLanguage: 'zz',
      aiOutputLanguage: 'pt',
      gridPageSize: 999,
      csvFormulaGuard: 'yes'
    });
    expect(invalid.aiInputLanguage).toBe('en');
    expect(invalid.aiOutputLanguage).toBe('en');
    expect(invalid.gridPageSize).toBe(500);
    expect(invalid.csvFormulaGuard).toBe(false);
  });
});

describe('isSafeHttpUrl', () => {
  it('accepts only http and https URLs', () => {
    expect(isSafeHttpUrl('https://example.com/list')).toBe(true);
    expect(isSafeHttpUrl('http://localhost:3000')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('chrome://extensions')).toBe(false);
    expect(isSafeHttpUrl('')).toBe(false);
  });
});
