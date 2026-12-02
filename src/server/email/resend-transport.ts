import { Resend } from "resend";

import {
  DEFAULT_EMAIL_PROVIDER_TIMEOUT_MS,
  EmailProviderError,
  type EmailMessage,
  type EmailSendResult,
  type EmailTransport,
} from "./transport-policy.ts";
import { recordDependencyFailure } from "../observability/metrics.ts";

export interface ResendSendPayload {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly tags?: readonly { readonly name: string; readonly value: string }[];
}

export interface ResendSendOptions {
  readonly idempotencyKey?: string;
}

export interface ResendSdkResponseLike {
  readonly data: { readonly id: string } | null;
  readonly error: {
    readonly message?: string;
    readonly name?: string;
    readonly statusCode?: number | null;
  } | null;
}

export interface ResendEmailClientLike {
  send(
    payload: ResendSendPayload,
    options?: ResendSendOptions,
  ): Promise<ResendSdkResponseLike>;
}

export interface ResendTransportOptions {
  readonly apiKey?: string;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  readonly clientOverride?: ResendEmailClientLike;
}

function isRetryableStatusCode(statusCode: number | null | undefined): boolean {
  if (typeof statusCode !== "number") return false;
  return statusCode === 429 || statusCode === 408 || statusCode >= 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Production Resend email transport.
 *
 * Security & Reliability Guarantees:
 * - Server-only API key handling; never logs API keys, recipient addresses,
 *   verification tokens, reset links, or message bodies.
 * - Forwards stable operation-specific Idempotency-Key so retries and
 *   duplicate invocations cannot produce duplicate outbound emails.
 * - Enforces bounded per-attempt timeouts and bounded retries ONLY on
 *   transient failures (429 / 5xx / timeout / network errors) when an
 *   idempotency key is present.
 * - Honestly reports `accepted: true, delivered: false, deliveryStatus: "accepted_by_provider"`
 *   because provider HTTP acceptance does not prove final inbox delivery.
 * - Sanitizes all provider errors into EmailProviderError (503).
 */
export class ResendEmailTransport implements EmailTransport {
  readonly name = "resend";
  readonly #client: ResendEmailClientLike;
  readonly #timeoutMs: number;
  readonly #maxRetries: number;
  readonly #retryBaseDelayMs: number;

  constructor(options: ResendTransportOptions) {
    if (options.clientOverride) {
      this.#client = options.clientOverride;
    } else {
      if (!options.apiKey) {
        throw new EmailProviderError(
          "Resend API key is required for ResendEmailTransport.",
          false,
        );
      }
      const resend = new Resend(options.apiKey);
      this.#client = {
        send: async (payload, sendOptions) => {
          const response = await resend.emails.send(
            {
              from: payload.from,
              to: payload.to,
              subject: payload.subject,
              html: payload.html,
              text: payload.text,
              tags: payload.tags
                ? payload.tags.map((t) => ({ name: t.name, value: t.value }))
                : undefined,
            },
            sendOptions?.idempotencyKey
              ? { idempotencyKey: sendOptions.idempotencyKey }
              : undefined,
          );
          return {
            data: response.data ? { id: response.data.id } : null,
            error: response.error
              ? {
                  message: response.error.message,
                  name: response.error.name,
                  statusCode:
                    "statusCode" in response.error &&
                    typeof response.error.statusCode === "number"
                      ? response.error.statusCode
                      : null,
                }
              : null,
          };
        },
      };
    }

    this.#timeoutMs = options.timeoutMs ?? DEFAULT_EMAIL_PROVIDER_TIMEOUT_MS;
    this.#maxRetries = Math.min(2, Math.max(0, options.maxRetries ?? 2));
    this.#retryBaseDelayMs = Math.max(10, options.retryBaseDelayMs ?? 150);
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const payload: ResendSendPayload = {
      from: message.from,
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      tags: [{ name: "kind", value: message.kind }],
    };

    const sendOptions: ResendSendOptions | undefined = message.idempotencyKey
      ? { idempotencyKey: message.idempotencyKey }
      : undefined;

    // Only retry transient errors when an idempotency key guarantees safe deduplication
    const maxAttempts = message.idempotencyKey ? 1 + this.#maxRetries : 1;

    let lastError: EmailProviderError = new EmailProviderError(
      "Email provider could not accept the message at this time.",
      true,
    );

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const response = await Promise.race<ResendSdkResponseLike>([
          this.#client.send(payload, sendOptions),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error("RESEND_PROVIDER_TIMEOUT"));
            }, this.#timeoutMs);
          }),
        ]);

        if (response.error) {
          const retryable = isRetryableStatusCode(response.error.statusCode);
          lastError = new EmailProviderError(
            retryable
              ? "Email provider is temporarily unavailable. Please try again shortly."
              : "Email provider rejected the outbound message.",
            retryable,
          );
          if (retryable && attempt < maxAttempts) {
            await sleep(this.#retryBaseDelayMs * attempt);
            continue;
          }
          recordDependencyFailure(
            "email_provider",
            retryable ? "RESEND_TRANSIENT_ERROR" : "RESEND_REJECTED",
          );
          throw lastError;
        }

        const providerId = response.data?.id?.trim();
        if (!providerId) {
          throw new EmailProviderError(
            "Email provider returned an incomplete acceptance response.",
            false,
          );
        }

        return {
          accepted: true,
          delivered: false,
          deliveryStatus: "accepted_by_provider",
          messageId: providerId,
          transport: this.name,
          idempotencyKey: message.idempotencyKey,
        };
      } catch (err) {
        if (err instanceof EmailProviderError) {
          if (err.retryable && attempt < maxAttempts) {
            lastError = err;
            await sleep(this.#retryBaseDelayMs * attempt);
            continue;
          }
          throw err;
        }

        // Network failure or bounded timeout — sanitized, never leaks secrets or URLs
        lastError = new EmailProviderError(
          "Email provider request timed out or failed transiently.",
          true,
        );
        if (attempt < maxAttempts) {
          await sleep(this.#retryBaseDelayMs * attempt);
          continue;
        }
        throw lastError;
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
    }

    throw lastError;
  }
}
