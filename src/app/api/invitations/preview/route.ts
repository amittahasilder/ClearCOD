import { NextResponse } from "next/server";

import { validateSameOriginRequest } from "@/server/auth/origin-guard";
import { previewInvitationByRawToken } from "@/server/services/team-management";

/**
 * GET is explicitly disallowed so invitation tokens are never placed in URL
 * query strings, server access logs, or Referer headers.
 */
export async function GET(): Promise<Response> {
  return NextResponse.json(
    { code: "METHOD_NOT_ALLOWED", message: "Use POST with token in JSON body." },
    {
      status: 405,
      headers: { Allow: "POST", "Referrer-Policy": "no-referrer" },
    },
  );
}

export async function POST(request: Request): Promise<Response> {
  const originCheck = validateSameOriginRequest(
    request.headers,
    process.env.BETTER_AUTH_URL,
  );
  if (!originCheck.ok) {
    return NextResponse.json(
      { code: "INVALID_ORIGIN", message: "Cross-origin requests are not permitted." },
      { status: 403, headers: { "Referrer-Policy": "no-referrer" } },
    );
  }

  let body: { token?: unknown };
  try {
    body = (await request.json()) as { token?: unknown };
  } catch {
    return NextResponse.json(
      { code: "INVALID_INPUT", message: "Invalid JSON payload." },
      { status: 400, headers: { "Referrer-Policy": "no-referrer" } },
    );
  }

  const preview = await previewInvitationByRawToken(body.token);
  if (!preview) {
    return NextResponse.json(
      { code: "INVITATION_INVALID", message: "This invitation link is invalid." },
      {
        status: 404,
        headers: {
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
        },
      },
    );
  }

  return NextResponse.json(
    { ok: true, invitation: preview },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}
