"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { AuthShell } from "@/components/auth/auth-shell";
import {
  ROLE_LABELS,
  type OrganizationRole,
} from "@/lib/organizations/validation";

export interface WorkspaceOption {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly role: OrganizationRole;
  readonly currencyCode: string;
  readonly timezone: string;
}

interface WorkspaceSelectorScreenProps {
  readonly workspaces: readonly WorkspaceOption[];
  readonly destination?: string;
}

export function WorkspaceSelectorScreen({
  workspaces,
  destination = "/dashboard",
}: WorkspaceSelectorScreenProps) {
  const router = useRouter();
  const [selectingId, setSelectingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSelect(orgId: string) {
    if (selectingId) return;
    setSelectingId(orgId);
    setError(null);

    try {
      const res = await fetch("/api/organizations/select", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId: orgId }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setError(data?.message || "Unable to open the selected workspace.");
        setSelectingId(null);
        return;
      }

      router.push(destination);
      router.refresh();
    } catch {
      setError("Unable to reach ClearCOD. Please try again.");
      setSelectingId(null);
    }
  }

  return (
    <AuthShell wide>
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
          Workspace Selection
        </p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#0B1B34]">
          Choose a business workspace
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Your account has active access to multiple ClearCOD workspaces. Select
          the workspace you want to open.
        </p>

        {error && (
          <div
            role="alert"
            className="mt-5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
          >
            {error}
          </div>
        )}

        <ul className="mt-6 space-y-3">
          {workspaces.map((ws) => (
            <li key={ws.id}>
              <button
                type="button"
                disabled={Boolean(selectingId)}
                onClick={() => handleSelect(ws.id)}
                className="flex w-full items-center justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-4 text-left transition-colors hover:border-[#1D4ED8] hover:bg-blue-50/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-[#0B1B34]">
                    {ws.name}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Role: {ROLE_LABELS[ws.role]} • Bangladesh ({ws.currencyCode})
                    • {ws.timezone}
                  </p>
                </div>
                <span className="inline-flex shrink-0 items-center rounded-lg bg-[#1D4ED8] px-3 py-1.5 text-xs font-medium text-white">
                  {selectingId === ws.id ? "Opening..." : "Open →"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </AuthShell>
  );
}
