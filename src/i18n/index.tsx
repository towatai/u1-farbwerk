import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { detectLocale, translator, type LanguagePreference, type Locale, type Translate } from './messages';

const LANGUAGE_STORAGE_KEY = 'u1-farbwerk-language';

interface I18nValue {
  locale: Locale;
  preference: LanguagePreference;
  setPreference: (preference: LanguagePreference) => void;
  t: Translate;
}

const I18nContext = createContext<I18nValue | null>(null);

function readPreference(): LanguagePreference {
  try {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (stored === 'de' || stored === 'en' || stored === 'auto') return stored;
  } catch {
    // Storage unavailable: automatic detection is used.
  }
  return 'auto';
}

function readBrowserLanguages(): string[] {
  if (typeof navigator === 'undefined') return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length) return [...navigator.languages];
  return navigator.language ? [navigator.language] : [];
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<LanguagePreference>(readPreference);
  const [browserLanguages, setBrowserLanguages] = useState<string[]>(readBrowserLanguages);
  const locale = preference === 'auto' ? detectLocale(browserLanguages) : preference;

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    const onLanguageChange = () => setBrowserLanguages(readBrowserLanguages());
    window.addEventListener('languagechange', onLanguageChange);
    return () => window.removeEventListener('languagechange', onLanguageChange);
  }, []);

  const setPreference = useCallback((next: LanguagePreference) => {
    setPreferenceState(next);
    try {
      if (next === 'auto') localStorage.removeItem(LANGUAGE_STORAGE_KEY);
      else localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
    } catch {
      // The selection still applies for this visit.
    }
  }, []);

  const value = useMemo<I18nValue>(
    () => ({ locale, preference, setPreference, t: translator(locale) }),
    [locale, preference, setPreference],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside I18nProvider');
  return value;
}
