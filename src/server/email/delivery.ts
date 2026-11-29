import { IsolatedFileCaptureTransport } from "./file-capture-transport.ts";
import {
  buildOrganizationInvitationEmail,
  buildPasswordChangedNotification,
  buildPasswordResetEmail,
  buildVerificationEmail,
} from "./templates.ts";
import {
  EmailServiceUnavailableError,
  resolveEmailTransportPolicy,
  type EmailEnvSource,
  type EmailSendResult,
  type EmailTransport,
} from "./transport-policy.ts";

export interface AuthEmailDeliveryService {
  sendVerificationEmail(params: {
    readonly recipientName: string;
    readonly recipientEmail: string;
    readonly verificationUrl: string;
    readonly expiresInSeconds: number;
  }): Promise<EmailSendResult>;
  sendPasswordResetEmail(params: {
    readonly recipientName: string;
    readonly recipientEmail: string;
    readonly resetUrl: string;
    readonly expiresInSeconds: number;
  }): Promise<EmailSendResult>;
  sendPasswordChangedNotification(params: {
    readonly recipientName: string;
    readonly recipientEmail: string;
    readonly changedAtUtc: string;
  }): Promise<EmailSendResult>;
  sendOrganizationInvitationEmail(params: {
    readonly recipientEmail: string;
    readonly inviterName: string;
    readonly organizationName: string;
    readonly roleLabel: string;
    readonly invitationUrl: string;
    readonly expiresInSeconds: number;
  }): Promise<EmailSendResult>;
}

function buildTransport(
  env: EmailEnvSource,
  cwd: string,
): { readonly transport: EmailTransport; readonly from: string } {
  const policy = resolveEmailTransportPolicy(env, cwd);
  if (!policy.configured) {
    throw new EmailServiceUnavailableError(policy.unavailableReason);
  }

  if (policy.mode === "test-capture" && policy.captureFilePath) {
    return {
      transport: new IsolatedFileCaptureTransport(policy.captureFilePath),
      from: policy.from,
    };
  }

  throw new EmailServiceUnavailableError(
    "No operational email transport is configured.",
  );
}

export function createEmailDeliveryService(
  env: EmailEnvSource = process.env,
  cwd: string = process.cwd(),
): AuthEmailDeliveryService {
  return {
    async sendVerificationEmail(params) {
      const { transport, from } = buildTransport(env, cwd);
      const message = buildVerificationEmail({
        ...params,
        from,
      });
      return transport.send(message);
    },

    async sendPasswordResetEmail(params) {
      const { transport, from } = buildTransport(env, cwd);
      const message = buildPasswordResetEmail({
        ...params,
        from,
      });
      return transport.send(message);
    },

    async sendPasswordChangedNotification(params) {
      const { transport, from } = buildTransport(env, cwd);
      const message = buildPasswordChangedNotification({
        ...params,
        from,
      });
      return transport.send(message);
    },

    async sendOrganizationInvitationEmail(params) {
      const { transport, from } = buildTransport(env, cwd);
      const message = buildOrganizationInvitationEmail({
        ...params,
        from,
      });
      return transport.send(message);
    },
  };
}
