import type { Metadata } from "next";
import { headers } from "next/headers";

import { AuthShell } from "@/components/auth/auth-shell";
import { InviteAcceptPanel } from "@/components/team/invite-accept-panel";
import { getAuth } from "@/server/auth/auth";
import { getAuthenticatedDomainIdentity } from "@/server/services/user-identity";

export const instant = false;

export const metadata: Metadata = {
  title: "Accept Invitation — ClearCOD",
  description: "Review and accept your ClearCOD workspace invitation.",
};

export default async function InviteAcceptPage() {
  const requestHeaders = await headers();

  let isSignedIn = false;
  let emailVerified = false;
  let hasDomainIdentity = false;
  let signedInEmail: string | null = null;

  const rawSession = await getAuth().api.getSession({
    headers: requestHeaders,
  });

  if (rawSession?.session && rawSession.user) {
    isSignedIn = true;
    emailVerified = rawSession.user.emailVerified === true;
    signedInEmail = rawSession.user.email;

    if (emailVerified) {
      try {
        const mapped = await getAuthenticatedDomainIdentity(requestHeaders);
        hasDomainIdentity = Boolean(mapped.identity);
      } catch {
        hasDomainIdentity = false;
      }
    }
  }

  return (
    <AuthShell>
      <InviteAcceptPanel
        isSignedIn={isSignedIn}
        emailVerified={emailVerified}
        hasDomainIdentity={hasDomainIdentity}
        signedInEmail={signedInEmail}
      />
    </AuthShell>
  );
}
