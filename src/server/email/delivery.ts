import { IsolatedFileCaptureTransport } from "./file-capture-transport.ts";
import {
  ResendEmailTransport,
  type ResendEmailClientLike,
} from "./resend-transport.ts";
import {
  buildOrganizationInvitationEmail,
  buildPasswordChangedNotification,
  buildPasswordResetEmail,
  buildVerificationEmail,
} from "./templates.ts";
import {
  assertTrustedActionUrl,
  buildEmailIdempotencyKey,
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
    readonly operationKey?: string;
  }): Promise<EmailSendResult>;
  sendPasswordResetEmail(params: {
    readonly recipientName: string;
    readonly recipientEmail: string;
    readonly resetUrl: string;
    readonly expiresInSeconds: number;
    readonly operationKey?: string;
  }): Promise<EmailSendResult>;
  sendPasswordChangedNotification(params: {
    readonly recipientName: string;
    readonly recipientEmail: string;
    readonly changedAtUtc: string;
    readonly operationKey?: string;
  }): Promise<EmailSendResult>;
  sendOrganizationInvitationEmail(params: {
    readonly recipientEmail: string;
    readonly inviterName: string;
    readonly organizationName: string;
    readonly roleLabel: string;
    readonly invitationUrl: string;
    readonly expiresInSeconds: number;
    readonly operationKey?: string;
  }): Promise<EmailSendResult>;
}

export interface CreateEmailDeliveryServiceOptions {
  readonly transportOverride?: EmailTransport;
  readonly resendClientOverride?: ResendEmailClientLike;
  readonly resendRetryBaseDelayMs?: number;
}

function buildTransport(
  env: EmailEnvSource,
  cwd: string,
  options?: CreateEmailDeliveryServiceOptions,
): { readonly transport: EmailTransport; readonly from: string } {
  const policy = resolveEmailTransportPolicy(env, cwd);
  if (options?.transportOverride) {
    return {
      transport: options.transportOverride,
      from: policy.from,
    };
  }

  if (!policy.configured) {
    throw new EmailServiceUnavailableError(policy.unavailableReason);
  }

  if (policy.mode === "test-capture" && policy.captureFilePath) {
    return {
      transport: new IsolatedFileCaptureTransport(policy.captureFilePath),
      from: policy.from,
    };
  }

  if (policy.mode === "resend" && policy.resendApiKey) {
    return {
      transport: new ResendEmailTransport({
        apiKey: policy.resendApiKey,
        timeoutMs: policy.providerTimeoutMs,
        retryBaseDelayMs: options?.resendRetryBaseDelayMs,
        clientOverride: options?.resendClientOverride,
      }),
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
  options?: CreateEmailDeliveryServiceOptions,
): AuthEmailDeliveryService {
  return {
    async sendVerificationEmail(params) {
      const { transport, from } = buildTransport(env, cwd, options);
      const trustedUrl = assertTrustedActionUrl(params.verificationUrl, env);
      const message = buildVerificationEmail({
        ...params,
        verificationUrl: trustedUrl,
        from,
      });
      const idempotencyKey = buildEmailIdempotencyKey({
        kind: "email_verification",
        recipientEmail: params.recipientEmail,
        operationKey: params.operationKey ?? trustedUrl,
      });
      return transport.send({ ...message, idempotencyKey });
    },

    async sendPasswordResetEmail(params) {
      const { transport, from } = buildTransport(env, cwd, options);
      const trustedUrl = assertTrustedActionUrl(params.resetUrl, env);
      const message = buildPasswordResetEmail({
        ...params,
        resetUrl: trustedUrl,
        from,
      });
      const idempotencyKey = buildEmailIdempotencyKey({
        kind: "password_reset",
        recipientEmail: params.recipientEmail,
        operationKey: params.operationKey ?? trustedUrl,
      });
      return transport.send({ ...message, idempotencyKey });
    },

    async sendPasswordChangedNotification(params) {
      const { transport, from } = buildTransport(env, cwd, options);
      const message = buildPasswordChangedNotification({
        ...params,
        from,
      });
      const idempotencyKey = buildEmailIdempotencyKey({
        kind: "password_changed",
        recipientEmail: params.recipientEmail,
        operationKey: params.operationKey ?? params.changedAtUtc,
      });
      return transport.send({ ...message, idempotencyKey });
    },

    async sendOrganizationInvitationEmail(params) {
      const { transport, from } = buildTransport(env, cwd, options);
      const trustedUrl = assertTrustedActionUrl(params.invitationUrl, env);
      const message = buildOrganizationInvitationEmail({
        ...params,
        invitationUrl: trustedUrl,
        from,
      });
      const idempotencyKey = buildEmailIdempotencyKey({
        kind: "organization_invitation",
        recipientEmail: params.recipientEmail,
        operationKey: params.operationKey ?? trustedUrl,
      });
      return transport.send({ ...message, idempotencyKey });
    },
  };
}
