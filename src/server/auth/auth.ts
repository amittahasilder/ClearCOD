import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { eq } from "drizzle-orm";

import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  normalizeOAuthEnvValue,
} from "@/lib/auth/validation";
import { getAuthDb } from "@/server/auth/auth-db";
import { getAppDbPool } from "@/server/db/app-db";
import { authUser, betterAuthDrizzleSchema } from "@/server/db/auth-schema";
import {
  createEmailDeliveryService,
  EmailProviderError,
  resolveTokenExpirations,
} from "@/server/email/service";
import {
  evaluateOnlineSandboxPolicy,
  isApprovedSandboxUserEmail,
} from "@/server/security/online-sandbox-policy";

function resolveAuthConfig() {
  const secret = (process.env.BETTER_AUTH_SECRET ?? "").trim();
  if (secret.length < 32) {
    throw new Error(
      "BETTER_AUTH_SECRET must be configured with at least 32 characters.",
    );
  }

  const rawBaseUrl = (process.env.BETTER_AUTH_URL ?? "").trim();
  if (!rawBaseUrl) {
    throw new Error(
      "BETTER_AUTH_URL must be configured to match the local loopback preview URL.",
    );
  }

  let parsedBaseUrl: URL;
  try {
    parsedBaseUrl = new URL(rawBaseUrl);
  } catch {
    throw new Error("BETTER_AUTH_URL is not a valid URL.");
  }

  const isLoopbackHost =
    parsedBaseUrl.hostname === "127.0.0.1" ||
    parsedBaseUrl.hostname === "localhost";

  // Keep public production registration disabled until production email delivery
  // and merchant onboarding controls are finalized. Multi-factor verified online
  // sandbox mode enables registration ONLY for explicitly allowlisted test emails.
  const isLocalDevOnly =
    process.env.NODE_ENV !== "production" && isLoopbackHost;
  const isVerifiedOnlineSandbox = evaluateOnlineSandboxPolicy(
    process.env,
  ).enabled;

  const tokenExpirations = resolveTokenExpirations(process.env);

  const googleClientId = normalizeOAuthEnvValue(process.env.GOOGLE_CLIENT_ID);
  const googleClientSecret = normalizeOAuthEnvValue(
    process.env.GOOGLE_CLIENT_SECRET,
  );
  const enableSandboxGoogleOAuth =
    isVerifiedOnlineSandbox &&
    googleClientId.length > 10 &&
    googleClientSecret.length > 10;

  return {
    secret,
    baseURL: parsedBaseUrl.origin,
    trustedOrigins: [parsedBaseUrl.origin],
    isLocalDevOnly,
    isVerifiedOnlineSandbox,
    enableSandboxGoogleOAuth,
    googleClientId,
    googleClientSecret,
    useSecureCookies: parsedBaseUrl.protocol === "https:",
    tokenExpirations,
  };
}

function createAuthInstance() {
  const cfg = resolveAuthConfig();
  const emailService = createEmailDeliveryService();

  return betterAuth({
    appName: "ClearCOD",
    baseURL: cfg.baseURL,
    secret: cfg.secret,
    trustedOrigins: cfg.trustedOrigins,
    onAPIError: {
      errorURL: "/login",
    },
    database: drizzleAdapter(getAuthDb(), {
      provider: "pg",
      schema: betterAuthDrizzleSchema,
      // Enable PostgreSQL transactions so password reset atomically consumes the
      // single-use token, revokes all sessions, and updates the password hash.
      transaction: true,
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      // Always require verified email addresses before creating ordinary sessions.
      requireEmailVerification: true,
      // Public production sign-up remains disabled outside local loopback dev
      // or multi-factor verified online sandbox mode (email allowlist enforced).
      disableSignUp: !(cfg.isLocalDevOnly || cfg.isVerifiedOnlineSandbox),
      autoSignIn: false,
      resetPasswordTokenExpiresIn: cfg.tokenExpirations.passwordResetExpiresIn,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        try {
          await emailService.sendPasswordResetEmail({
            recipientName: user.name,
            recipientEmail: user.email,
            resetUrl: url,
            expiresInSeconds: cfg.tokenExpirations.passwordResetExpiresIn,
          });
        } catch (err) {
          // Prevent account enumeration during transient email provider failures:
          // unconfigured/misconfigured transport is already rejected pre-lookup by
          // preflightEmailDelivery (503). Swallowing transient provider errors here
          // guarantees identical generic responses for known vs unknown emails.
          if (err instanceof EmailProviderError) {
            return;
          }
          throw err;
        }
      },
      onPasswordReset: async ({ user }) => {
        try {
          const changedAtUtc =
            new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC";
          await emailService.sendPasswordChangedNotification({
            recipientName: user.name,
            recipientEmail: user.email,
            changedAtUtc,
          });
        } catch {
          // Security notification delivery failure must not roll back an
          // already-committed password reset. Never log sensitive fields.
        }
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: false,
      expiresIn: cfg.tokenExpirations.emailVerificationExpiresIn,
      sendVerificationEmail: async ({ user, url }) => {
        await emailService.sendVerificationEmail({
          recipientName: user.name,
          recipientEmail: user.email,
          verificationUrl: url,
          expiresInSeconds: cfg.tokenExpirations.emailVerificationExpiresIn,
        });
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // 24 hours
      cookieCache: {
        // Always verify sessions server-side against auth.session in PostgreSQL
        enabled: false,
      },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 30,
      customRules: {
        "/sign-in/email": {
          window: 60,
          max: 10,
        },
        "/sign-up/email": {
          window: 60,
          max: 10,
        },
        "/send-verification-email": {
          window: 60,
          max: 3,
        },
        "/request-password-reset": {
          window: 60,
          max: 5,
        },
        "/reset-password": {
          window: 60,
          max: 10,
        },
      },
    },
    advanced: {
      useSecureCookies: cfg.useSecureCookies,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      },
    },
    ...(cfg.enableSandboxGoogleOAuth
      ? {
          socialProviders: {
            google: {
              clientId: cfg.googleClientId,
              clientSecret: cfg.googleClientSecret,
            },
          },
          databaseHooks: {
            user: {
              create: {
                before: async (user) => {
                  const email = typeof user.email === "string" ? user.email : "";
                  if (
                    !user.emailVerified ||
                    !isApprovedSandboxUserEmail(email, process.env)
                  ) {
                    throw new Error(
                      "SANDBOX_ACCESS_RESTRICTED: Only approved verified test accounts may access this isolated sandbox.",
                    );
                  }
                  return { data: user };
                },
              },
            },
            session: {
              create: {
                before: async (session) => {
                  const rows = await getAuthDb()
                    .select({
                      email: authUser.email,
                      emailVerified: authUser.emailVerified,
                    })
                    .from(authUser)
                    .where(eq(authUser.id, session.userId))
                    .limit(1);
                  const matched = rows[0];
                  if (
                    !matched ||
                    matched.emailVerified !== true ||
                    !isApprovedSandboxUserEmail(matched.email, process.env)
                  ) {
                    throw new Error(
                      "SANDBOX_ACCESS_RESTRICTED: Only approved verified test accounts may access this isolated sandbox.",
                    );
                  }
                  return { data: session };
                },
                after: async (session) => {
                  // Provision domain profile idempotently after auth.user is committed so
                  // verified Google OAuth users route cleanly to /onboarding or /dashboard.
                  const pool = getAppDbPool();
                  const client = await pool.connect();
                  try {
                    await client.query("BEGIN");
                    await client.query(
                      `SELECT domain_user_id FROM public.ensure_authenticated_user_identity($1)`,
                      [session.userId],
                    );
                    await client.query("COMMIT");
                  } catch {
                    await client.query("ROLLBACK").catch(() => {});
                  } finally {
                    client.release();
                  }
                },
              },
            },
          },
        }
      : {}),
    plugins: [nextCookies()],
  });
}

type ClearCodAuth = ReturnType<typeof createAuthInstance>;

const globalForAuth = globalThis as unknown as {
  __clearcodAuthInstance?: ClearCodAuth;
};

export function getAuth(): ClearCodAuth {
  if (!globalForAuth.__clearcodAuthInstance) {
    globalForAuth.__clearcodAuthInstance = createAuthInstance();
  }
  return globalForAuth.__clearcodAuthInstance;
}
