import { createHmac, createHash } from "node:crypto";

export type RateLimitEnvSource = Readonly<Record<string, string | undefined>>;

/**
 * Produces a privacy-preserving 24-hex-char identifier suitable for Redis keys.
 * Uses HMAC-SHA256 keyed with BETTER_AUTH_SECRET when available (or SHA-256
 * with a domain-separated prefix in isolated offline tests) so raw emails,
 * tokens, IP addresses, or user identifiers are NEVER stored in Redis keys.
 */
export function hashRateLimitIdentifier(
  rawIdentifier: string,
  purpose: string,
  env: RateLimitEnvSource = process.env,
): string {
  const normalized = rawIdentifier.trim().toLowerCase();
  const secret = (env.BETTER_AUTH_SECRET ?? "").trim();
  const payload = `clearcod:rl:v1:${purpose}:${normalized}`;

  if (secret.length >= 16) {
    return createHmac("sha256", secret)
      .update(payload)
      .digest("hex")
      .slice(0, 24);
  }

  return createHash("sha256").update(payload).digest("hex").slice(0, 24);
}

/**
 * Builds a privacy-preserving rate-limit key from trusted server-verified
 * organization and actor identifiers (never from client-supplied headers/bodies).
 */
export function buildAuthenticatedRateLimitKey(
  params: {
    readonly organizationId: string;
    readonly actorUserId: string;
    readonly resourceId?: string;
  },
  env: RateLimitEnvSource = process.env,
): string {
  const orgHash = hashRateLimitIdentifier(params.organizationId, "org", env);
  const actorHash = hashRateLimitIdentifier(params.actorUserId, "actor", env);
  if (params.resourceId) {
    const resHash = hashRateLimitIdentifier(params.resourceId, "res", env);
    return `org:${orgHash}:usr:${actorHash}:res:${resHash}`;
  }
  return `org:${orgHash}:usr:${actorHash}`;
}

/**
 * Builds a privacy-preserving key for authenticated user-only endpoints
 * (e.g. invitation acceptance prior to organization membership).
 */
export function buildUserRateLimitKey(
  actorUserId: string,
  env: RateLimitEnvSource = process.env,
): string {
  const actorHash = hashRateLimitIdentifier(actorUserId, "actor", env);
  return `usr:${actorHash}`;
}

const ALLOWED_TRUSTED_PROXY_HEADERS = new Set([
  "cf-connecting-ip",
  "x-vercel-forwarded-for",
  "fly-client-ip",
  "fastly-client-ip",
]);

/**
 * Derives an unauthenticated edge bucket key WITHOUT trusting arbitrary
 * client-supplied X-Forwarded-For or X-Real-IP headers.
 *
 * Only reads a platform-verified edge IP header when the server operator
 * explicitly sets CLEARCOD_TRUSTED_PROXY_HEADER to one of the allowlisted
 * reverse-proxy headers. Otherwise falls back to a shared route-scoped bucket
 * so attackers cannot bypass rate limits by spoofing X-Forwarded-For.
 */
export function resolveUntrustedEdgeRateLimitKey(
  headers: Headers,
  routeKey: string,
  env: RateLimitEnvSource = process.env,
): string {
  const configuredHeader = (env.CLEARCOD_TRUSTED_PROXY_HEADER ?? "")
    .trim()
    .toLowerCase();

  let rawClientKey = "shared-edge-bucket";
  if (configuredHeader && ALLOWED_TRUSTED_PROXY_HEADERS.has(configuredHeader)) {
    const headerVal = headers.get(configuredHeader)?.split(",")[0]?.trim();
    if (headerVal && headerVal.length <= 64) {
      rawClientKey = headerVal;
    }
  }

  const clientHash = hashRateLimitIdentifier(rawClientKey, `edge:${routeKey}`, env);
  return `edge:${clientHash}`;
}
