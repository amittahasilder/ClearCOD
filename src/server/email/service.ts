import "server-only";

export {
  createEmailDeliveryService,
  type AuthEmailDeliveryService,
} from "./delivery";
export {
  EmailConfigurationError,
  EmailServiceUnavailableError,
  preflightEmailDelivery,
  resolveEmailTransportPolicy,
  resolveTokenExpirations,
} from "./transport-policy";
