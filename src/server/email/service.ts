import "server-only";

export {
  createEmailDeliveryService,
  type AuthEmailDeliveryService,
  type CreateEmailDeliveryServiceOptions,
} from "./delivery";
export {
  ResendEmailTransport,
  type ResendEmailClientLike,
} from "./resend-transport";
export {
  assertTrustedActionUrl,
  buildEmailIdempotencyKey,
  EmailConfigurationError,
  EmailProviderError,
  EmailServiceUnavailableError,
  preflightEmailDelivery,
  resolveEmailTransportPolicy,
  resolveTokenExpirations,
} from "./transport-policy";
