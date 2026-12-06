"use client";

import { useAppPreferences } from "@/components/providers/app-providers";

export function SandboxBanner() {
  const { t } = useAppPreferences();
  if (process.env.NEXT_PUBLIC_ONLINE_SANDBOX_MODE !== "true") {
    return null;
  }

  return (
    <div
      role="status"
      className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-center text-xs font-medium text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200"
    >
      <span className="font-semibold uppercase tracking-wide">
        ISOLATED ONLINE SANDBOX:
      </span>{" "}
      {t.common.syntheticDataNotice}
    </div>
  );
}
