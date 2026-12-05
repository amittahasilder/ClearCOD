import { APP_BRAND } from "../config/brand.ts";

export const SUPPORTED_LOCALES = ["en", "bn", "zh-CN"] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

export const LOCALE_STORAGE_KEY = "clearcod_locale";
export const LOCALE_COOKIE_KEY = "clearcod_locale";

export interface LocaleDescriptor {
  readonly code: AppLocale;
  readonly nativeName: string;
  readonly englishName: string;
  readonly shortLabel: string;
  readonly intlTag: string;
}

export const LOCALE_META: Readonly<Record<AppLocale, LocaleDescriptor>> = {
  en: {
    code: "en",
    nativeName: "English",
    englishName: "English",
    shortLabel: "EN",
    intlTag: "en-US",
  },
  bn: {
    code: "bn",
    nativeName: "বাংলা",
    englishName: "Bengali",
    shortLabel: "বাং",
    intlTag: "bn-BD",
  },
  "zh-CN": {
    code: "zh-CN",
    nativeName: "简体中文",
    englishName: "Simplified Chinese",
    shortLabel: "中文",
    intlTag: "zh-CN",
  },
};

export function isSupportedLocale(value: unknown): value is AppLocale {
  return (
    typeof value === "string" &&
    (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

export function getDefaultLocale(): AppLocale {
  return APP_BRAND.defaultLocale;
}
