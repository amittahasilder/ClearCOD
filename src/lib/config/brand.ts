/**
 * Central Brand & Theme Configuration (ClearCOD v1.0.0).
 *
 * Buyers can customize application identity via NEXT_PUBLIC_* environment
 * variables without modifying core business or security code.
 */
export const APP_BRAND = {
  name: (process.env.NEXT_PUBLIC_APP_NAME ?? "").trim() || "ClearCOD",
  tagline:
    (process.env.NEXT_PUBLIC_APP_TAGLINE ?? "").trim() ||
    "Courier COD Settlement Reconciliation",
  supportEmail:
    (process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "").trim() ||
    "support@example.com",
  theme: {
    primaryNavy: "#0B1B34",
    accentBlue: "#1D4ED8",
    fontFamily: "Geist",
  },
} as const;
