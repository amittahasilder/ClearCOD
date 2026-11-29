export interface OriginValidationResult {
  readonly ok: boolean;
  readonly reason?: string;
}

/**
 * Enforces same-origin CSRF protection for authenticated state-changing requests.
 * Requires a valid Origin (or same-origin Referer fallback) matching trustedOrigin
 * and rejects explicit cross-site Fetch Metadata headers.
 */
export function validateSameOriginRequest(
  requestHeaders: Pick<Headers, "get">,
  trustedOriginRaw: string | undefined,
): OriginValidationResult {
  const trimmedTrusted = (trustedOriginRaw ?? "").trim();
  if (!trimmedTrusted) {
    return { ok: false, reason: "Trusted origin is not configured." };
  }

  let trustedOrigin: string;
  try {
    trustedOrigin = new URL(trimmedTrusted).origin;
  } catch {
    return { ok: false, reason: "Trusted origin configuration is invalid." };
  }

  const secFetchSite = (requestHeaders.get("sec-fetch-site") ?? "")
    .trim()
    .toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return { ok: false, reason: "Cross-site request blocked." };
  }

  const originHeader = (requestHeaders.get("origin") ?? "").trim();
  if (originHeader) {
    if (originHeader === "null") {
      return { ok: false, reason: "Null origin is not permitted." };
    }
    try {
      if (new URL(originHeader).origin === trustedOrigin) {
        return { ok: true };
      }
      return { ok: false, reason: "Origin header does not match trusted origin." };
    } catch {
      return { ok: false, reason: "Invalid Origin header." };
    }
  }

  const refererHeader = (requestHeaders.get("referer") ?? "").trim();
  if (refererHeader) {
    try {
      if (new URL(refererHeader).origin === trustedOrigin) {
        return { ok: true };
      }
      return {
        ok: false,
        reason: "Referer header does not match trusted origin.",
      };
    } catch {
      return { ok: false, reason: "Invalid Referer header." };
    }
  }

  return { ok: false, reason: "Missing Origin header." };
}
