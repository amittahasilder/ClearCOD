import {
  getDefaultLocale,
  isSupportedLocale,
  LOCALE_META,
  SUPPORTED_LOCALES,
  type AppLocale,
} from "./config.ts";
import { bn } from "./dictionaries/bn.ts";
import { en, type TranslationDictionary } from "./dictionaries/en.ts";
import { zhCN } from "./dictionaries/zh-cn.ts";

export {
  getDefaultLocale,
  isSupportedLocale,
  LOCALE_COOKIE_KEY,
  LOCALE_META,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  type AppLocale,
} from "./config.ts";
export {
  formatLocaleBdtFromPoisha,
  formatLocaleDate,
  formatLocaleInteger,
} from "./format.ts";
export type { TranslationDictionary };

const DICTIONARIES: Readonly<Record<AppLocale, TranslationDictionary>> = {
  en,
  bn,
  "zh-CN": zhCN,
};

export function getDictionary(locale: AppLocale): TranslationDictionary {
  return DICTIONARIES[locale] ?? en;
}

export function resolveSafeLocale(raw: unknown): AppLocale {
  return isSupportedLocale(raw) ? raw : getDefaultLocale();
}

export function listSupportedLocales() {
  return SUPPORTED_LOCALES.map((code) => LOCALE_META[code]);
}
