/**
 * Central White-Label Brand, Theme, and Locale Configuration (ClearCOD v1.0.0).
 *
 * Buyers can customize application identity, logo, favicon, support email,
 * default theme mode, default locale, and approved accent color via
 * NEXT_PUBLIC_* environment variables without editing core source files.
 */

export type BrandThemeMode = "light" | "dark" | "system";
export type BrandLocale = "en" | "bn" | "zh-CN";

const APPROVED_THEMES = new Set<BrandThemeMode>(["light", "dark", "system"]);
const APPROVED_LOCALES = new Set<BrandLocale>(["en", "bn", "zh-CN"]);
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;

function resolveThemeMode(raw: string | undefined): BrandThemeMode {
  const normalized = (raw ?? "").trim().toLowerCase() as BrandThemeMode;
  return APPROVED_THEMES.has(normalized) ? normalized : "system";
}

function resolveDefaultLocale(raw: string | undefined): BrandLocale {
  const trimmed = (raw ?? "").trim();
  if (APPROVED_LOCALES.has(trimmed as BrandLocale)) {
    return trimmed as BrandLocale;
  }
  return "en";
}

function resolveSafeUrl(raw: string | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function resolveHexColor(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? "").trim();
  return HEX_COLOR_PATTERN.test(trimmed) ? trimmed : fallback;
}

export const APP_BRAND = {
  name: (process.env.NEXT_PUBLIC_APP_NAME ?? "").trim() || "ClearCOD",
  tagline:
    (process.env.NEXT_PUBLIC_APP_TAGLINE ?? "").trim() ||
    "Courier COD Settlement Reconciliation",
  supportEmail:
    (process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "").trim() ||
    "support@example.com",
  logoUrl: resolveSafeUrl(process.env.NEXT_PUBLIC_LOGO_URL),
  faviconUrl: resolveSafeUrl(process.env.NEXT_PUBLIC_FAVICON_URL),
  defaultTheme: resolveThemeMode(process.env.NEXT_PUBLIC_DEFAULT_THEME),
  defaultLocale: resolveDefaultLocale(process.env.NEXT_PUBLIC_DEFAULT_LOCALE),
  theme: {
    primaryNavy: "#0B1B34",
    accentBlue: resolveHexColor(
      process.env.NEXT_PUBLIC_ACCENT_COLOR,
      "#1D4ED8",
    ),
    fontFamily: "Geist, Noto Sans Bengali, Noto Sans SC",
  },
} as const;
