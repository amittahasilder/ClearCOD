"use client";

import { useAppPreferences } from "@/components/providers/app-providers";
import {
  listSupportedLocales,
  isSupportedLocale,
  type AppLocale,
} from "@/lib/i18n";
import { THEME_MODES, type ThemeMode } from "@/lib/theme/config";

export function ThemeToggle({ compact = false }: { readonly compact?: boolean }) {
  const { themeMode, setThemeMode, t } = useAppPreferences();

  const labels: Record<ThemeMode, string> = {
    light: t.common.themeLight,
    dark: t.common.themeDark,
    system: t.common.themeSystem,
  };

  function cycleTheme() {
    const idx = THEME_MODES.indexOf(themeMode);
    const next = THEME_MODES[(idx + 1) % THEME_MODES.length] ?? "system";
    setThemeMode(next);
  }

  if (compact) {
    return (
      <button
        type="button"
        onClick={cycleTheme}
        aria-label={`${t.common.switchTheme}: ${labels[themeMode]}`}
        title={`${t.common.switchTheme}: ${labels[themeMode]}`}
        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
      >
        <ThemeIcon mode={themeMode} />
        <span className="hidden sm:inline">{labels[themeMode]}</span>
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label={t.common.switchTheme}
      className="inline-flex items-center rounded-lg border border-slate-300 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-900"
    >
      {THEME_MODES.map((mode) => {
        const active = themeMode === mode;
        return (
          <button
            key={mode}
            type="button"
            onClick={() => setThemeMode(mode)}
            aria-pressed={active}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
              active
                ? "bg-[#1D4ED8] text-white shadow-xs"
                : "text-slate-600 hover:text-[#0B1B34] dark:text-slate-300 dark:hover:text-white"
            }`}
          >
            <ThemeIcon mode={mode} />
            <span>{labels[mode]}</span>
          </button>
        );
      })}
    </div>
  );
}

function ThemeIcon({ mode }: { readonly mode: ThemeMode }) {
  if (mode === "light") {
    return (
      <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="3.5" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M10 2.5V4.2M10 15.8V17.5M2.5 10H4.2M15.8 10H17.5M4.7 4.7L5.9 5.9M14.1 14.1L15.3 15.3M15.3 4.7L14.1 5.9M5.9 14.1L4.7 15.3"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (mode === "dark") {
    return (
      <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M15.8 12.6A6.5 6.5 0 017.4 4.2a6.5 6.5 0 108.4 8.4z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="2.5" y="3.5" width="15" height="10.5" rx="1.8" stroke="currentColor" strokeWidth="1.5" />
      <path d="M7 16.5H13M10 14V16.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function LanguageSelector({ compact = false }: { readonly compact?: boolean }) {
  const { locale, setLocale, t } = useAppPreferences();
  const locales = listSupportedLocales();

  return (
    <div className="inline-flex items-center">
      <label className="sr-only" htmlFor={compact ? "compact-locale-select" : "locale-select"}>
        {t.common.switchLanguage}
      </label>
      <select
        id={compact ? "compact-locale-select" : "locale-select"}
        aria-label={t.common.switchLanguage}
        value={locale}
        onChange={(event) => {
          const next = event.target.value;
          if (isSupportedLocale(next)) {
            setLocale(next);
          }
        }}
        className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-[#0B1B34] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
      >
        {locales.map((item) => (
          <option key={item.code} value={item.code}>
            {compact ? item.shortLabel : item.nativeName}
          </option>
        ))}
      </select>
    </div>
  );
}

export function PreferencesPanel() {
  const { locale, setLocale, themeMode, setThemeMode, t, toast } =
    useAppPreferences();
  const locales = listSupportedLocales();

  function handleLocaleChange(next: AppLocale) {
    setLocale(next);
    toast(t.common.preferencesUpdated, "success");
  }

  function handleThemeChange(next: ThemeMode) {
    setThemeMode(next);
    toast(t.common.preferencesUpdated, "success");
  }

  return (
    <section
      id="preferences"
      aria-labelledby="preferences-heading"
      className="mt-6 rounded-2xl border border-slate-200 bg-slate-50/70 p-5 dark:border-slate-700 dark:bg-[#0A1628]"
    >
      <h2
        id="preferences-heading"
        className="text-base font-semibold text-[#0B1B34] dark:text-white"
      >
        {t.preferences.title}
      </h2>
      <p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">
        {t.preferences.subtitle}
      </p>

      <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2">
        <div>
          <p className="text-xs font-semibold text-[#0B1B34] dark:text-slate-100">
            {t.preferences.appearanceLabel}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {t.preferences.appearanceHint}
          </p>
          <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={t.preferences.appearanceLabel}>
            {THEME_MODES.map((mode) => {
              const active = themeMode === mode;
              const label =
                mode === "light"
                  ? t.common.themeLight
                  : mode === "dark"
                    ? t.common.themeDark
                    : t.common.themeSystem;
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleThemeChange(mode)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                    active
                      ? "border-[#1D4ED8] bg-[#1D4ED8] text-white"
                      : "border-slate-300 bg-white text-[#0B1B34] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  }`}
                >
                  <ThemeIcon mode={mode} />
                  {label}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <p className="text-xs font-semibold text-[#0B1B34] dark:text-slate-100">
            {t.preferences.languageLabel}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {t.preferences.languageHint}
          </p>
          <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={t.preferences.languageLabel}>
            {locales.map((item) => {
              const active = locale === item.code;
              return (
                <button
                  key={item.code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleLocaleChange(item.code)}
                  className={`inline-flex items-center rounded-lg border px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] ${
                    active
                      ? "border-[#1D4ED8] bg-[#1D4ED8] text-white"
                      : "border-slate-300 bg-white text-[#0B1B34] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  }`}
                >
                  {item.nativeName}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <p className="mt-4 text-[11px] text-slate-500 dark:text-slate-400">
        {t.preferences.savedLocallyNote}
      </p>
    </section>
  );
}
