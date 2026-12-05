"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { useAppPreferences } from "@/components/providers/app-providers";
import { authClient } from "@/lib/auth/client";

export function LogoutButton() {
  const router = useRouter();
  const { t, toast } = useAppPreferences();
  const [signingOut, setSigningOut] = useState(false);

  async function handleLogout() {
    setSigningOut(true);
    try {
      const { error } = await authClient.signOut();
      if (error) {
        toast(t.auth.authServiceUnavailable, "error");
        setSigningOut(false);
        return;
      }
      router.push("/login");
      router.refresh();
    } catch {
      toast(t.auth.authServiceUnavailable, "error");
      setSigningOut(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleLogout}
      disabled={signingOut}
      className="inline-flex h-9 items-center justify-center rounded-lg bg-[#0B1B34] px-3.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600 sm:text-sm dark:border dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
    >
      {signingOut ? t.common.signingOut : t.common.logout}
    </button>
  );
}
