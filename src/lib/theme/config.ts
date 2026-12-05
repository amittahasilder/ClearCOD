import { APP_BRAND } from "../config/brand.ts";

export const THEME_MODES = ["light", "dark", "system"] as const;
export type ThemeMode = (typeof THEME_MODES)[number];
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "clearcod_theme";

export function isThemeMode(value: unknown): value is ThemeMode {
  return (
    typeof value === "string" &&
    (THEME_MODES as readonly string[]).includes(value)
  );
}

export function resolveTheme(
  mode: ThemeMode,
  prefersDark: boolean,
): ResolvedTheme {
  if (mode === "dark") {
    return "dark";
  }
  if (mode === "light") {
    return "light";
  }
  return prefersDark ? "dark" : "light";
}

export function getDefaultThemeMode(): ThemeMode {
  return APP_BRAND.defaultTheme;
}

/**
 * Generates a compact, static, CSP-safe inline script that applies the stored
 * or system theme and locale lang attribute before first paint to prevent FOUC
 * and hydration flicker.
 */
export function buildPreHydrationInitScript(
  defaultTheme: ThemeMode,
  defaultLocale: string,
): string {
  return `(function(){try{var k='${THEME_STORAGE_KEY}';var m=localStorage.getItem(k);if(m!=='light'&&m!=='dark'&&m!=='system'){m='${defaultTheme}';}var d=m==='dark'||(m==='system'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);var r=document.documentElement;r.classList.toggle('dark',d);r.dataset.theme=m;r.style.colorScheme=d?'dark':'light';var lk='clearcod_locale';var l=localStorage.getItem(lk);if(l!=='en'&&l!=='bn'&&l!=='zh-CN'){l='${defaultLocale}';}r.lang=l;}catch(e){}})();`;
}
