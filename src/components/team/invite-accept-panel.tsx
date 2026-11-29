"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

import { ROLE_LABELS } from "@/lib/organizations/validation";
import type { InvitationPreview } from "@/server/services/team-management";

const PENDING_TOKEN_STORAGE_KEY = "clearcod_pending_invite_token";

interface InviteAcceptPanelProps {
  readonly isSignedIn: boolean;
  readonly emailVerified: boolean;
  readonly hasDomainIdentity: boolean;
  readonly signedInEmail: string | null;
}

export function InviteAcceptPanel({
  isSignedIn,
  emailVerified,
  hasDomainIdentity,
  signedInEmail,
}: InviteAcceptPanelProps) {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [manualInput, setManualInput] = useState("");
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [mappedProfile, setMappedProfile] = useState(hasDomainIdentity);
  const [settingUpProfile, setSettingUpProfile] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function fetchPreview(rawToken: string): Promise<
    | { ok: true; invitation: InvitationPreview }
    | { ok: false; message: string }
  > {
    try {
      const res = await fetch("/api/invitations/preview", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: rawToken }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        invitation?: InvitationPreview;
        message?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.invitation) {
        return {
          ok: false,
          message:
            data?.message || "This invitation link is invalid or unavailable.",
        };
      }
      return { ok: true, invitation: data.invitation };
    } catch {
      return {
        ok: false,
        message: "Unable to verify invitation details right now.",
      };
    }
  }

  async function loadPreview(rawToken: string) {
    setLoadingPreview(true);
    setPreviewError(null);
    setPreview(null);

    const result = await fetchPreview(rawToken);
    if (!result.ok) {
      setPreviewError(result.message);
    } else {
      setPreview(result.invitation);
    }
    setLoadingPreview(false);
  }

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      let extracted = "";
      const rawHash = window.location.hash ?? "";
      if (rawHash.startsWith("#")) {
        const hashParams = new URLSearchParams(rawHash.slice(1));
        extracted = (hashParams.get("token") ?? "").trim();
        // Immediately clear fragment from browser URL bar & history
        window.history.replaceState(null, "", "/invite/accept");
      }

      if (extracted) {
        window.sessionStorage.setItem(PENDING_TOKEN_STORAGE_KEY, extracted);
      }

      const resolved =
        extracted ||
        (window.sessionStorage.getItem(PENDING_TOKEN_STORAGE_KEY) ?? "").trim();

      if (!resolved) {
        await Promise.resolve();
        if (!cancelled) {
          setLoadingPreview(false);
        }
        return;
      }

      const result = await fetchPreview(resolved);
      if (cancelled) return;

      setToken(resolved);
      if (!result.ok) {
        setPreviewError(result.message);
        setPreview(null);
      } else {
        setPreview(result.invitation);
        setPreviewError(null);
      }
      setLoadingPreview(false);
    }

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleManualLookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = manualInput.trim();
    if (!cleaned) return;
    window.sessionStorage.setItem(PENDING_TOKEN_STORAGE_KEY, cleaned);
    setToken(cleaned);
    await loadPreview(cleaned);
  }

  async function handleCompleteProfileFirst() {
    if (settingUpProfile) return;
    setSettingUpProfile(true);
    setActionError(null);

    try {
      const res = await fetch("/api/account/profile-setup", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setActionError(
          data?.message || "Unable to complete application profile setup.",
        );
      } else {
        setMappedProfile(true);
      }
    } catch {
      setActionError("Unable to reach ClearCOD. Please try again.");
    } finally {
      setSettingUpProfile(false);
    }
  }

  async function handleAcceptInvitation() {
    if (accepting || !token) return;
    setAccepting(true);
    setActionError(null);

    try {
      const res = await fetch("/api/invitations/accept", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setActionError(data?.message || "Unable to accept invitation.");
        setAccepting(false);
        return;
      }

      window.sessionStorage.removeItem(PENDING_TOKEN_STORAGE_KEY);
      router.push("/dashboard");
      router.refresh();
    } catch {
      setActionError("Unable to reach ClearCOD. Please try again.");
      setAccepting(false);
    }
  }

  const invitationUsable =
    preview &&
    preview.status === "PENDING" &&
    !preview.isExpired &&
    preview.organizationIsActive;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs sm:p-8">
      <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
        Workspace Invitation
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#0B1B34]">
        Accept workspace invitation
      </h1>

      {loadingPreview ? (
        <div
          role="status"
          className="mt-5 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3 text-sm text-slate-700"
        >
          Checking invitation status...
        </div>
      ) : !token ? (
        <form onSubmit={handleManualLookup} className="mt-5 space-y-4">
          <p className="text-sm text-slate-600">
            Open the invitation link from your email, or paste your invitation
            token below to review and accept.
          </p>
          <div>
            <label
              htmlFor="manual-invite-token"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
            >
              Invitation Token
            </label>
            <input
              id="manual-invite-token"
              type="text"
              required
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              placeholder="Paste single-use invitation token"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20"
            />
          </div>
          <button
            type="submit"
            className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1E40AF]"
          >
            Review Invitation
          </button>
        </form>
      ) : previewError ? (
        <div
          role="alert"
          className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {previewError}
        </div>
      ) : preview ? (
        <div className="mt-5 space-y-5">
          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4 text-sm">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Invited Workspace
            </p>
            <p className="mt-1 text-base font-semibold text-[#0B1B34]">
              {preview.organizationName}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Assigned Role:{" "}
              <span className="font-semibold text-[#0B1B34]">
                {ROLE_LABELS[preview.role]}
              </span>
            </p>
          </div>

          {!invitationUsable ? (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              {preview.status === "ACCEPTED"
                ? "This invitation has already been accepted."
                : preview.status === "REVOKED"
                  ? "This invitation has been revoked by the workspace owner."
                  : "This invitation has expired. Ask the workspace owner to send a new invitation."}
            </div>
          ) : !isSignedIn ? (
            <div className="space-y-3">
              <p className="text-sm text-slate-600">
                Sign in or create a verified ClearCOD account using the exact
                email address this invitation was sent to.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Link
                  href="/login?next=%2Finvite%2Faccept"
                  className="inline-flex items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1E40AF]"
                >
                  Sign In
                </Link>
                <Link
                  href="/register"
                  className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-[#0B1B34] hover:bg-slate-50"
                >
                  Create Account
                </Link>
              </div>
            </div>
          ) : !emailVerified ? (
            <div className="space-y-3">
              <div
                role="alert"
                className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-900"
              >
                You must verify your email address before accepting this
                invitation.
              </div>
              <Link
                href="/verify-email?reason=unverified"
                className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1E40AF]"
              >
                Verify Email Address
              </Link>
            </div>
          ) : (
            <div className="space-y-4">
              {signedInEmail && (
                <p className="text-xs text-slate-600">
                  Signed in as{" "}
                  <span className="font-mono font-medium text-[#0B1B34]">
                    {signedInEmail}
                  </span>
                  . Your verified email must match the invited address.
                </p>
              )}

              {actionError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800"
                >
                  {actionError}
                </div>
              )}

              {!mappedProfile ? (
                <div className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/60 p-4">
                  <p className="text-xs leading-5 text-slate-700">
                    Complete your personal ClearCOD profile first—you do not
                    need to create your own business workspace to join{" "}
                    <span className="font-semibold text-[#0B1B34]">
                      {preview.organizationName}
                    </span>
                    .
                  </p>
                  <button
                    type="button"
                    disabled={settingUpProfile}
                    onClick={handleCompleteProfileFirst}
                    className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1E40AF] disabled:bg-slate-300"
                  >
                    {settingUpProfile
                      ? "Setting up profile..."
                      : "Step 1: Complete Application Profile"}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={accepting}
                  onClick={handleAcceptInvitation}
                  className="inline-flex w-full items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:bg-slate-300"
                >
                  {accepting
                    ? "Joining workspace..."
                    : `Accept Invitation & Join ${preview.organizationName}`}
                </button>
              )}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
