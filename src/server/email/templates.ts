import type { EmailMessage } from "./transport-policy.ts";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatExpiryMinutes(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes === 1 ? "1 minute" : `${minutes} minutes`;
}

export function buildVerificationEmail(params: {
  readonly recipientName: string;
  readonly recipientEmail: string;
  readonly from: string;
  readonly verificationUrl: string;
  readonly expiresInSeconds: number;
}): EmailMessage {
  const expiryLabel = formatExpiryMinutes(params.expiresInSeconds);
  const safeName = escapeHtml(params.recipientName || "there");
  const safeUrl = escapeHtml(params.verificationUrl);

  return {
    kind: "email_verification",
    to: params.recipientEmail,
    from: params.from,
    subject: "Verify your ClearCOD email address",
    text: [
      `Hello ${params.recipientName || "there"},`,
      "",
      "Please verify your email address to activate your ClearCOD account.",
      "",
      `Verification link (valid for ${expiryLabel}):`,
      params.verificationUrl,
      "",
      "If you did not create a ClearCOD account, you can safely ignore this email.",
    ].join("\n"),
    html: [
      `<div style="font-family:system-ui,-apple-system,sans-serif;color:#0B1B34;max-width:560px;margin:0 auto;padding:24px;">`,
      `<p style="font-size:12px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#1D4ED8;margin:0 0 8px;">ClearCOD Account Security</p>`,
      `<h1 style="font-size:20px;margin:0 0 12px;">Verify your email address</h1>`,
      `<p style="font-size:14px;line-height:1.6;color:#334155;">Hello ${safeName}, please confirm your email address to activate your ClearCOD account.</p>`,
      `<p style="margin:24px 0;"><a href="${safeUrl}" style="display:inline-block;background:#1D4ED8;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:8px;">Verify Email Address</a></p>`,
      `<p style="font-size:12px;line-height:1.5;color:#64748B;">This link expires in ${escapeHtml(expiryLabel)}. If you did not request this account, ignore this email.</p>`,
      `</div>`,
    ].join(""),
    metadata: {
      actionUrl: params.verificationUrl,
      expiresInSeconds: params.expiresInSeconds,
    },
  };
}

export function buildPasswordResetEmail(params: {
  readonly recipientName: string;
  readonly recipientEmail: string;
  readonly from: string;
  readonly resetUrl: string;
  readonly expiresInSeconds: number;
}): EmailMessage {
  const expiryLabel = formatExpiryMinutes(params.expiresInSeconds);
  const safeName = escapeHtml(params.recipientName || "there");
  const safeUrl = escapeHtml(params.resetUrl);

  return {
    kind: "password_reset",
    to: params.recipientEmail,
    from: params.from,
    subject: "Reset your ClearCOD password",
    text: [
      `Hello ${params.recipientName || "there"},`,
      "",
      "We received a request to reset your ClearCOD password.",
      "",
      `Single-use password reset link (valid for ${expiryLabel}):`,
      params.resetUrl,
      "",
      "Resetting your password will sign out all active sessions on your account.",
      "If you did not request a password reset, you can safely ignore this email.",
    ].join("\n"),
    html: [
      `<div style="font-family:system-ui,-apple-system,sans-serif;color:#0B1B34;max-width:560px;margin:0 auto;padding:24px;">`,
      `<p style="font-size:12px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#1D4ED8;margin:0 0 8px;">ClearCOD Account Security</p>`,
      `<h1 style="font-size:20px;margin:0 0 12px;">Reset your password</h1>`,
      `<p style="font-size:14px;line-height:1.6;color:#334155;">Hello ${safeName}, use the single-use button below to choose a new password for your ClearCOD account.</p>`,
      `<p style="margin:24px 0;"><a href="${safeUrl}" style="display:inline-block;background:#1D4ED8;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:8px;">Reset Password</a></p>`,
      `<p style="font-size:12px;line-height:1.5;color:#64748B;">This link expires in ${escapeHtml(expiryLabel)} and can only be used once. All existing sessions will be revoked upon reset.</p>`,
      `</div>`,
    ].join(""),
    metadata: {
      actionUrl: params.resetUrl,
      expiresInSeconds: params.expiresInSeconds,
    },
  };
}

export function buildPasswordChangedNotification(params: {
  readonly recipientName: string;
  readonly recipientEmail: string;
  readonly from: string;
  readonly changedAtUtc: string;
}): EmailMessage {
  const safeName = escapeHtml(params.recipientName || "there");
  const safeTime = escapeHtml(params.changedAtUtc);

  return {
    kind: "password_changed",
    to: params.recipientEmail,
    from: params.from,
    subject: "Your ClearCOD password was changed",
    text: [
      `Hello ${params.recipientName || "there"},`,
      "",
      `Your ClearCOD password was successfully reset on ${params.changedAtUtc}.`,
      "All previously active sessions have been signed out.",
      "",
      "If you did not perform this change, please contact support immediately and reset your password again.",
    ].join("\n"),
    html: [
      `<div style="font-family:system-ui,-apple-system,sans-serif;color:#0B1B34;max-width:560px;margin:0 auto;padding:24px;">`,
      `<p style="font-size:12px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#1D4ED8;margin:0 0 8px;">ClearCOD Security Alert</p>`,
      `<h1 style="font-size:20px;margin:0 0 12px;">Your password was changed</h1>`,
      `<p style="font-size:14px;line-height:1.6;color:#334155;">Hello ${safeName}, your ClearCOD password was reset at <strong>${safeTime}</strong>. All existing sessions have been signed out.</p>`,
      `<p style="font-size:12px;line-height:1.5;color:#64748B;">If you did not authorize this change, reset your password immediately.</p>`,
      `</div>`,
    ].join(""),
  };
}

export function buildOrganizationInvitationEmail(params: {
  readonly recipientEmail: string;
  readonly inviterName: string;
  readonly organizationName: string;
  readonly roleLabel: string;
  readonly from: string;
  readonly invitationUrl: string;
  readonly expiresInSeconds: number;
}): EmailMessage {
  const hours = Math.max(1, Math.round(params.expiresInSeconds / 3600));
  const expiryLabel = hours === 1 ? "1 hour" : `${hours} hours`;
  const safeInviter = escapeHtml(params.inviterName || "A workspace owner");
  const safeOrg = escapeHtml(params.organizationName);
  const safeRole = escapeHtml(params.roleLabel);
  const safeUrl = escapeHtml(params.invitationUrl);

  return {
    kind: "organization_invitation",
    to: params.recipientEmail,
    from: params.from,
    subject: `You are invited to join ${params.organizationName} on ClearCOD`,
    text: [
      "Hello,",
      "",
      `${params.inviterName || "A workspace owner"} invited you to join "${params.organizationName}" on ClearCOD with the ${params.roleLabel} role.`,
      "",
      `Single-use invitation link (valid for ${expiryLabel}):`,
      params.invitationUrl,
      "",
      "You must sign in with a verified ClearCOD account matching this exact email address to accept.",
      "If you did not expect this invitation, you can safely ignore this email.",
    ].join("\n"),
    html: [
      `<div style="font-family:system-ui,-apple-system,sans-serif;color:#0B1B34;max-width:560px;margin:0 auto;padding:24px;">`,
      `<p style="font-size:12px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#1D4ED8;margin:0 0 8px;">ClearCOD Workspace Invitation</p>`,
      `<h1 style="font-size:20px;margin:0 0 12px;">Join ${safeOrg}</h1>`,
      `<p style="font-size:14px;line-height:1.6;color:#334155;">${safeInviter} invited you to join <strong>${safeOrg}</strong> on ClearCOD as <strong>${safeRole}</strong>.</p>`,
      `<p style="margin:24px 0;"><a href="${safeUrl}" style="display:inline-block;background:#1D4ED8;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 18px;border-radius:8px;">Review &amp; Accept Invitation</a></p>`,
      `<p style="font-size:12px;line-height:1.5;color:#64748B;">This single-use invitation expires in ${escapeHtml(expiryLabel)}. You must sign in with a verified account matching this invited email address.</p>`,
      `</div>`,
    ].join(""),
    metadata: {
      actionUrl: params.invitationUrl,
      expiresInSeconds: params.expiresInSeconds,
    },
  };
}
