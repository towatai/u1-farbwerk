import { describe, expect, it } from 'vitest';
import { catalogs, detectLocale, translate } from './messages';

function placeholders(text: string): string[] {
  return Array.from(text.matchAll(/\{(\w+)\}/g), (match) => match[1]).sort();
}

describe('translations', () => {
  it('has the same non-empty keys in German and English', () => {
    const deKeys = Object.keys(catalogs.de).sort();
    const enKeys = Object.keys(catalogs.en).sort();
    expect(enKeys).toEqual(deKeys);
    for (const key of deKeys) {
      expect(catalogs.de[key as keyof typeof catalogs.de].trim().length).toBeGreaterThan(0);
      expect(catalogs.en[key as keyof typeof catalogs.en].trim().length).toBeGreaterThan(0);
    }
  });

  it('uses matching placeholders in both languages', () => {
    for (const key of Object.keys(catalogs.de) as (keyof typeof catalogs.de)[]) {
      expect(placeholders(catalogs.en[key])).toEqual(placeholders(catalogs.de[key]));
    }
  });

  it('interpolates parameters', () => {
    expect(translate('de', 'sync.noticeBase', { headCount: 4, occupied: 3, slots: 'T1 PLA' })).toBe(
      '4 Druckköpfe erkannt, 3 belegt (T1 PLA).',
    );
    expect(translate('en', 'sync.noticeBase', { headCount: 4, occupied: 3, slots: 'T1 PLA' })).toBe(
      '4 printheads detected, 3 loaded (T1 PLA).',
    );
  });
});

describe('browser language detection', () => {
  it('maps German variants to German', () => {
    expect(detectLocale(['de-DE'])).toBe('de');
    expect(detectLocale(['de-AT', 'en-US'])).toBe('de');
    expect(detectLocale(['de'])).toBe('de');
  });

  it('maps English variants to English', () => {
    expect(detectLocale(['en-GB'])).toBe('en');
    expect(detectLocale(['en-US', 'de-DE'])).toBe('en');
  });

  it('uses the first supported browser language and falls back to English', () => {
    expect(detectLocale(['fr-FR', 'de-CH', 'en-US'])).toBe('de');
    expect(detectLocale(['ja-JP', 'de-DE'])).toBe('de');
    expect(detectLocale(['fr-FR', 'es-ES'])).toBe('en');
    expect(detectLocale([])).toBe('en');
  });
});
