"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { authClient } from "@/lib/auth/client";

export function LogoutButton() {
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleLogout() {
    setSigningOut(true);
    setErrorMessage(null);
    try {
      const { error } = await authClient.signOut();
      if (error) {
        setErrorMessage("Could not sign out cleanly. Please try again.");
        setSigningOut(false);
        return;
      }
      router.push("/login");
      router.refresh();
    } catch {
      setErrorMessage("Unable to reach the authentication service.");
      setSigningOut(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <button
        type="button"
        onClick={handleLogout}
        disabled={signingOut}
        className="inline-flex items-center justify-center rounded-lg bg-[#0B1B34] px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
      >
        {signingOut ? "Signing out..." : "Log Out"}
      </button>
      {errorMessage && (
        <p role="alert" className="text-xs font-medium text-red-700">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
