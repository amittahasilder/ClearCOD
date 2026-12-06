"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { validateEmailAddress } from "@/lib/auth/validation";
import { ROLE_LABELS } from "@/lib/organizations/validation";
import {
  NON_OWNER_ASSIGNABLE_ROLES,
  ROLE_DESCRIPTIONS,
  type NonOwnerOrganizationRole,
} from "@/lib/rbac/permissions";
import type {
  OrganizationInvitationRecord,
  TeamMemberRecord,
} from "@/server/services/team-management";

interface TeamManagementPanelProps {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly initialMembers: readonly TeamMemberRecord[];
  readonly initialInvitations: readonly OrganizationInvitationRecord[];
  readonly capabilities: {
    readonly canInvite: boolean;
    readonly canManageInvitations: boolean;
    readonly canManageMembers: boolean;
  };
}

function formatUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function TeamManagementPanel({
  organizationId,
  organizationName,
  initialMembers,
  initialInvitations,
  capabilities,
}: TeamManagementPanelProps) {
  const router = useRouter();

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] =
    useState<NonOwnerOrganizationRole>("FINANCE");
  const [inviteSubmitting, setInviteSubmitting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);

  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [confirmAction, setConfirmAction] = useState<{
    readonly type: "SUSPEND" | "REACTIVATE" | "REVOKE_INVITE";
    readonly targetId: string;
    readonly label: string;
  } | null>(null);

  async function handleInviteSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inviteSubmitting) return;

    const emailCheck = validateEmailAddress(inviteEmail);
    if (!emailCheck.ok || !emailCheck.normalized) {
      setInviteError(emailCheck.error ?? "Enter a valid email address.");
      return;
    }

    setInviteError(null);
    setBannerError(null);
    setBannerSuccess(null);
    setInviteSubmitting(true);

    try {
      const res = await fetch("/api/team/invitations", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId,
          email: emailCheck.normalized,
          role: inviteRole,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setInviteError(data?.message || "Unable to send invitation.");
        setInviteSubmitting(false);
        return;
      }

      setInviteEmail("");
      setInviteRole("FINANCE");
      setInviteOpen(false);
      setInviteSubmitting(false);
      setBannerSuccess(
        `Invitation dispatched to ${emailCheck.normalized} (${ROLE_LABELS[inviteRole]}).`,
      );
      router.refresh();
    } catch {
      setInviteError("Unable to reach ClearCOD. Please try again.");
      setInviteSubmitting(false);
    }
  }

  async function handleRoleChange(
    membershipId: string,
    newRole: NonOwnerOrganizationRole,
  ) {
    if (busyId) return;
    setBusyId(membershipId);
    setBannerError(null);
    setBannerSuccess(null);

    try {
      const res = await fetch(`/api/team/members/${membershipId}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          organizationId,
          action: "CHANGE_ROLE",
          newRole,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setBannerError(data?.message || "Unable to change member role.");
      } else {
        setBannerSuccess(`Member role updated to ${ROLE_LABELS[newRole]}.`);
        router.refresh();
      }
    } catch {
      setBannerError("Unable to reach ClearCOD. Please try again.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleResendInvitation(invitationId: string) {
    if (busyId) return;
    setBusyId(invitationId);
    setBannerError(null);
    setBannerSuccess(null);

    try {
      const res = await fetch(`/api/team/invitations/${invitationId}/resend`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ organizationId }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setBannerError(data?.message || "Unable to resend invitation.");
      } else {
        setBannerSuccess(
          "Invitation resent with a fresh token. Previous invitation links have been invalidated.",
        );
        router.refresh();
      }
    } catch {
      setBannerError("Unable to reach ClearCOD. Please try again.");
    } finally {
      setBusyId(null);
    }
  }

  async function executeConfirmedAction() {
    if (!confirmAction || busyId) return;
    const action = confirmAction;
    setConfirmAction(null);
    setBusyId(action.targetId);
    setBannerError(null);
    setBannerSuccess(null);

    try {
      let res: Response;
      if (action.type === "REVOKE_INVITE") {
        res = await fetch(`/api/team/invitations/${action.targetId}/revoke`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ organizationId }),
        });
      } else {
        res = await fetch(`/api/team/members/${action.targetId}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            organizationId,
            action: action.type,
          }),
        });
      }

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setBannerError(data?.message || "Unable to complete action.");
      } else {
        setBannerSuccess(
          action.type === "REVOKE_INVITE"
            ? "Pending invitation revoked."
            : action.type === "SUSPEND"
              ? "Member suspended. Their workspace access has been revoked."
              : "Member reactivated with active workspace access.",
        );
        router.refresh();
      }
    } catch {
      setBannerError("Unable to reach ClearCOD. Please try again.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header Section */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-widest text-[#1D4ED8]">
              Team &amp; Access Control
            </p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight text-[#0B1B34] sm:text-2xl">
              {organizationName} Team
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {capabilities.canInvite
                ? "Invite non-owner team members, manage roles, and control active access."
                : "Read-only team directory. Only the workspace Owner can invite, suspend, or modify member roles."}
            </p>
          </div>

          {capabilities.canInvite && (
            <button
              type="button"
              onClick={() => {
                setInviteError(null);
                setInviteOpen(true);
              }}
              className="inline-flex shrink-0 items-center justify-center rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-[#1E40AF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
            >
              + Invite Member
            </button>
          )}
        </div>

        {process.env.NEXT_PUBLIC_ONLINE_SANDBOX_MODE === "true" && (
          <div
            role="note"
            className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
          >
            Online sandbox notice: Outbound invitation emails require a verified custom Resend domain and remain disabled in this isolated sandbox. Existing workspace roles and RBAC protections remain fully active.
          </div>
        )}

        {bannerSuccess && (
          <div
            role="status"
            aria-live="polite"
            className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900"
          >
            {bannerSuccess}
          </div>
        )}

        {bannerError && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-800"
          >
            {bannerError}
          </div>
        )}
      </section>

      {/* Team Members List */}
      <section
        aria-labelledby="team-members-heading"
        className="rounded-2xl border border-slate-200 bg-white shadow-xs"
      >
        <div className="border-b border-slate-200 px-6 py-4">
          <h3
            id="team-members-heading"
            className="text-base font-semibold text-[#0B1B34]"
          >
            Workspace Members ({initialMembers.length})
          </h3>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-6 py-3">Member</th>
                <th className="px-6 py-3">Role</th>
                <th className="px-6 py-3">Status</th>
                <th className="px-6 py-3">Joined</th>
                {capabilities.canManageMembers && (
                  <th className="px-6 py-3 text-right">Actions</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {initialMembers.map((m) => {
                const isEditable =
                  capabilities.canManageMembers &&
                  m.role !== "OWNER" &&
                  !m.isCurrentUser;
                const isBusy = busyId === m.membershipId;

                return (
                  <tr key={m.membershipId} className="hover:bg-slate-50/60">
                    <td className="px-6 py-4">
                      <p className="font-medium text-[#0B1B34]">
                        {m.fullName}{" "}
                        {m.isCurrentUser && (
                          <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                            You
                          </span>
                        )}
                      </p>
                      <p className="mt-0.5 font-mono text-xs text-slate-500">
                        {m.email}
                      </p>
                    </td>

                    <td className="px-6 py-4">
                      {isEditable && m.status === "ACTIVE" ? (
                        <div>
                          <label
                            htmlFor={`role-${m.membershipId}`}
                            className="sr-only"
                          >
                            Change role for {m.fullName}
                          </label>
                          <select
                            id={`role-${m.membershipId}`}
                            value={m.role}
                            disabled={isBusy}
                            onChange={(e) =>
                              handleRoleChange(
                                m.membershipId,
                                e.target.value as NonOwnerOrganizationRole,
                              )
                            }
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20 disabled:bg-slate-100"
                          >
                            {NON_OWNER_ASSIGNABLE_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {ROLE_LABELS[r]}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : (
                        <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-[#1D4ED8]">
                          {ROLE_LABELS[m.role]}
                        </span>
                      )}
                    </td>

                    <td className="px-6 py-4">
                      {m.status === "ACTIVE" ? (
                        <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                          Active
                        </span>
                      ) : m.status === "SUSPENDED" ? (
                        <span className="inline-flex items-center rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-800">
                          Suspended
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                          Invited
                        </span>
                      )}
                    </td>

                    <td className="px-6 py-4 font-mono text-xs text-slate-500">
                      {formatUtc(m.createdAt)}
                    </td>

                    {capabilities.canManageMembers && (
                      <td className="px-6 py-4 text-right">
                        {isEditable ? (
                          m.status === "ACTIVE" ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                setConfirmAction({
                                  type: "SUSPEND",
                                  targetId: m.membershipId,
                                  label: `${m.fullName} (${m.email})`,
                                })
                              }
                              className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50"
                            >
                              {isBusy ? "Updating..." : "Suspend"}
                            </button>
                          ) : m.status === "SUSPENDED" ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                setConfirmAction({
                                  type: "REACTIVATE",
                                  targetId: m.membershipId,
                                  label: `${m.fullName} (${m.email})`,
                                })
                              }
                              className="rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-50"
                            >
                              {isBusy ? "Updating..." : "Reactivate"}
                            </button>
                          ) : null
                        ) : (
                          <span className="text-xs text-slate-400">
                            Protected
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Invitations Section */}
      <section
        aria-labelledby="team-invitations-heading"
        className="rounded-2xl border border-slate-200 bg-white shadow-xs"
      >
        <div className="border-b border-slate-200 px-6 py-4">
          <h3
            id="team-invitations-heading"
            className="text-base font-semibold text-[#0B1B34]"
          >
            Invitations ({initialInvitations.length})
          </h3>
        </div>

        {initialInvitations.length === 0 ? (
          <div className="px-6 py-8 text-center text-sm text-slate-500">
            No workspace invitations have been sent yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-6 py-3">Invited Email</th>
                  <th className="px-6 py-3">Role</th>
                  <th className="px-6 py-3">Status</th>
                  <th className="px-6 py-3">Expires</th>
                  {capabilities.canManageInvitations && (
                    <th className="px-6 py-3 text-right">Actions</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {initialInvitations.map((inv) => {
                  const isBusy = busyId === inv.id;
                  return (
                    <tr key={inv.id} className="hover:bg-slate-50/60">
                      <td className="px-6 py-4 font-mono text-xs font-medium text-[#0B1B34]">
                        {inv.invitedEmail}
                      </td>
                      <td className="px-6 py-4 text-xs font-medium text-slate-700">
                        {ROLE_LABELS[inv.role]}
                      </td>
                      <td className="px-6 py-4">
                        {inv.status === "PENDING" ? (
                          <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                            Pending
                          </span>
                        ) : inv.status === "ACCEPTED" ? (
                          <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                            Accepted
                          </span>
                        ) : inv.status === "REVOKED" ? (
                          <span className="inline-flex items-center rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-800">
                            Revoked
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                            Expired
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 font-mono text-xs text-slate-500">
                        {formatUtc(inv.expiresAt)}
                      </td>
                      {capabilities.canManageInvitations && (
                        <td className="px-6 py-4 text-right">
                          {inv.status === "PENDING" ? (
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleResendInvitation(inv.id)}
                                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-[#0B1B34] hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8] disabled:opacity-50"
                              >
                                Resend
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() =>
                                  setConfirmAction({
                                    type: "REVOKE_INVITE",
                                    targetId: inv.id,
                                    label: inv.invitedEmail,
                                  })
                                }
                                className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50"
                              >
                                Revoke
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Invite Member Dialog */}
      {inviteOpen && capabilities.canInvite && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="invite-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <h3
              id="invite-dialog-title"
              className="text-lg font-semibold text-[#0B1B34]"
            >
              Invite Team Member
            </h3>
            <p className="mt-1 text-xs leading-5 text-slate-600">
              Send a single-use 48-hour invitation. The recipient must sign in
              with a verified account matching this exact email address.
            </p>

            {inviteError && (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800"
              >
                {inviteError}
              </div>
            )}

            <form onSubmit={handleInviteSubmit} className="mt-5 space-y-4">
              <div>
                <label
                  htmlFor="invite-member-email"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
                >
                  Email Address
                </label>
                <input
                  id="invite-member-email"
                  type="email"
                  required
                  disabled={inviteSubmitting}
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="teammate@example.com"
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20"
                />
              </div>

              <div>
                <label
                  htmlFor="invite-member-role"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-600"
                >
                  Workspace Role
                </label>
                <select
                  id="invite-member-role"
                  disabled={inviteSubmitting}
                  value={inviteRole}
                  onChange={(e) =>
                    setInviteRole(e.target.value as NonOwnerOrganizationRole)
                  }
                  className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-[#0B1B34] focus:border-[#1D4ED8] focus:outline-2 focus:outline-[#1D4ED8]/20"
                >
                  {NON_OWNER_ASSIGNABLE_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-xs leading-5 text-slate-500">
                  {ROLE_DESCRIPTIONS[inviteRole]}
                </p>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  disabled={inviteSubmitting}
                  onClick={() => setInviteOpen(false)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-[#0B1B34] hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={inviteSubmitting}
                  className="rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E40AF] disabled:bg-slate-300"
                >
                  {inviteSubmitting ? "Sending..." : "Send Invitation"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirmation Dialog (Suspend / Reactivate / Revoke) */}
      {confirmAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-action-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <h3
              id="confirm-action-title"
              className="text-lg font-semibold text-[#0B1B34]"
            >
              {confirmAction.type === "SUSPEND"
                ? "Suspend Team Member?"
                : confirmAction.type === "REACTIVATE"
                  ? "Reactivate Team Member?"
                  : "Revoke Pending Invitation?"}
            </h3>
            <p className="mt-2 text-sm text-slate-600">
              {confirmAction.type === "SUSPEND"
                ? `Suspending ${confirmAction.label} immediately revokes their access to ${organizationName} while preserving historical audit records.`
                : confirmAction.type === "REACTIVATE"
                  ? `Reactivating ${confirmAction.label} restores their active access to ${organizationName}.`
                  : `Revoking the invitation for ${confirmAction.label} immediately invalidates the link.`}
            </p>
            <div className="mt-5 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmAction(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-[#0B1B34] hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeConfirmedAction}
                className={
                  confirmAction.type === "REACTIVATE"
                    ? "rounded-lg bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-800"
                    : "rounded-lg bg-red-700 px-4 py-2 text-xs font-medium text-white hover:bg-red-800"
                }
              >
                {confirmAction.type === "SUSPEND"
                  ? "Confirm Suspend"
                  : confirmAction.type === "REACTIVATE"
                    ? "Confirm Reactivate"
                    : "Confirm Revoke"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
