import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

import type {
  CapturedEmailRecord,
  EmailMessage,
  EmailSendResult,
  EmailTransport,
} from "./transport-policy.ts";

/**
 * Isolated local-only capture transport for authorized development and
 * integration tests. Never writes messages or tokens to console/stdout,
 * never exposes an HTTP endpoint, and writes exclusively to a Git-ignored
 * private directory on local disk.
 */
export class IsolatedFileCaptureTransport implements EmailTransport {
  readonly name = "test-capture";
  readonly #captureFilePath: string;

  constructor(captureFilePath: string) {
    this.#captureFilePath = captureFilePath;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const id = randomUUID();
    const record: CapturedEmailRecord = {
      id,
      capturedAt: new Date().toISOString(),
      transport: "test-capture",
      kind: message.kind,
      from: message.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      idempotencyKey: message.idempotencyKey,
      actionUrl: message.metadata?.actionUrl,
      expiresInSeconds: message.metadata?.expiresInSeconds,
    };

    const dir = path.dirname(this.#captureFilePath);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await appendFile(this.#captureFilePath, `${JSON.stringify(record)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });

    return {
      accepted: true,
      delivered: true,
      deliveryStatus: "captured_locally",
      messageId: id,
      transport: this.name,
      idempotencyKey: message.idempotencyKey,
    };
  }
}
