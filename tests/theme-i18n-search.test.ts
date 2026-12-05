import assert from "node:assert/strict";
import test from "node:test";

import {
  formatLocaleBdtFromPoisha,
  formatLocaleDate,
  formatLocaleInteger,
  getDictionary,
  isSupportedLocale,
  SUPPORTED_LOCALES,
} from "../src/lib/i18n/index.ts";
import { roleHasPermission } from "../src/lib/rbac/permissions.ts";
import {
  buildPreHydrationInitScript,
  isThemeMode,
  resolveTheme,
} from "../src/lib/theme/config.ts";

function collectKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      keys.push(...collectKeys(v as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

test("THEME-1: resolves Light, Dark, and System modes deterministically and generates safe pre-hydration script", () => {
  assert.equal(isThemeMode("light"), true);
  assert.equal(isThemeMode("dark"), true);
  assert.equal(isThemeMode("system"), true);
  assert.equal(isThemeMode("neon"), false);

  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");

  const script = buildPreHydrationInitScript("system", "en");
  assert.ok(script.includes("clearcod_theme"));
  assert.ok(script.includes("clearcod_locale"));
  assert.ok(script.includes("prefers-color-scheme: dark"));
});

test("I18N-1: English (en), Bengali (bn), and Simplified Chinese (zh-CN) dictionaries have 100% key parity and non-empty values", () => {
  assert.deepEqual([...SUPPORTED_LOCALES], ["en", "bn", "zh-CN"]);
  assert.equal(isSupportedLocale("en"), true);
  assert.equal(isSupportedLocale("bn"), true);
  assert.equal(isSupportedLocale("zh-CN"), true);
  assert.equal(isSupportedLocale("fr"), false);

  const enDict = getDictionary("en");
  const enKeys = collectKeys(enDict as unknown as Record<string, unknown>);
  assert.ok(enKeys.length > 100, "Expected comprehensive translation coverage");

  for (const locale of SUPPORTED_LOCALES) {
    const dict = getDictionary(locale);
    const keys = collectKeys(dict as unknown as Record<string, unknown>);
    assert.deepEqual(keys, enKeys, `Key mismatch for locale ${locale}`);

    for (const key of keys) {
      const value = key
        .split(".")
        .reduce<unknown>(
          (acc, part) => (acc as Record<string, unknown>)[part],
          dict,
        );
      assert.equal(typeof value, "string", `${locale}.${key} must be string`);
      assert.ok(
        (value as string).trim().length > 0,
        `${locale}.${key} must be non-empty`,
      );
    }
  }
});

test("I18N-2: locale-aware BDT poisha formatter preserves exact BIGINT precision above MAX_SAFE_INTEGER and BDT currency", () => {
  assert.equal(formatLocaleBdtFromPoisha(BigInt(283000), "en"), "BDT 2,830");
  assert.equal(formatLocaleBdtFromPoisha(BigInt(283050), "en"), "BDT 2,830.50");
  assert.equal(formatLocaleBdtFromPoisha(BigInt(-15000000), "bn"), "-BDT ১,৫০,০০০");
  assert.equal(formatLocaleBdtFromPoisha(BigInt(12500000), "zh-CN"), "BDT 125,000");

  // Exact >MAX_SAFE_INTEGER precision check (no floating-point drift)
  assert.equal(
    formatLocaleBdtFromPoisha("900719925474099305", "en"),
    "BDT 9,007,199,254,740,993.05",
  );
  assert.equal(formatLocaleInteger(125000, "bn"), "১,২৫,০০০");

  const enDate = formatLocaleDate("2026-12-03T00:00:00Z", "en");
  const bnDate = formatLocaleDate("2026-12-03T00:00:00Z", "bn");
  const zhDate = formatLocaleDate("2026-12-03T00:00:00Z", "zh-CN");
  assert.ok(enDate.length > 0 && bnDate.length > 0 && zhDate.length > 0);
});

test("SEARCH-RBAC-1: role permission boundaries restrict financial search scopes for OPERATIONS and VIEWER roles", () => {
  // OWNER & FINANCE can read settlements, receipts, and discrepancies
  assert.equal(roleHasPermission("OWNER", "settlements:read"), true);
  assert.equal(roleHasPermission("FINANCE", "receipts:read"), true);
  assert.equal(roleHasPermission("FINANCE", "discrepancies:read"), true);

  // OPERATIONS cannot read financial settlement/receipt/discrepancy scopes
  assert.equal(roleHasPermission("OPERATIONS", "orders:read"), true);
  assert.equal(roleHasPermission("OPERATIONS", "shipments:read"), true);
  assert.equal(roleHasPermission("OPERATIONS", "settlements:read"), false);
  assert.equal(roleHasPermission("OPERATIONS", "receipts:read"), false);
  assert.equal(roleHasPermission("OPERATIONS", "discrepancies:read"), false);

  // VIEWER is read-only and cannot mutate or read restricted discrepancy/reconciliation review scopes
  assert.equal(roleHasPermission("VIEWER", "orders:write"), false);
  assert.equal(roleHasPermission("VIEWER", "receipts:write"), false);
  assert.equal(roleHasPermission("VIEWER", "discrepancies:read"), false);
});
