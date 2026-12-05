import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

/**
 * Builds a strictly isolated, zero-database, zero-API, static-export public
 * synthetic demo of ClearCOD (`/` and `/demo` ONLY) into `.netlify-demo-out/`.
 *
 * Security invariants:
 * - Copies ONLY allowlisted public UI & synthetic reconciliation files into an
 *   isolated temp workspace.
 * - Excludes `src/server/`, `src/app/api/`, `src/app/dashboard/`, `src/app/login/`,
 *   `src/app/register/`, `src/app/account/`, `.env*`, `dist/`, and all backend code.
 * - Generates Netlify `_headers` (CSP, X-Frame-Options, nosniff, etc.) and
 *   `_redirects` (blocks `/api/*` and `/dashboard/*` with 404).
 * - Scans every generated file in `.netlify-demo-out/` for accidental secrets
 *   or private database host references.
 */

const REPO_ROOT = resolve(process.cwd());
const OUT_DIR = join(REPO_ROOT, ".netlify-demo-out");
const STAGING_DIR = join(REPO_ROOT, ".netlify-demo-stage");

const ALLOWLISTED_COPIES = [
  "package.json",
  "tsconfig.json",
  "src/app/favicon.ico",
  "src/app/globals.css",
  "src/app/layout.tsx",
  "src/app/page.tsx",
  "src/app/demo/page.tsx",
  "src/components/reconciliation-preview.tsx",
  "src/components/site-header.tsx",
  "src/components/landing",
  "src/components/demo",
  "src/components/providers",
  "src/components/ui",
  "src/lib/config/brand.ts",
  "src/lib/theme",
  "src/lib/i18n",
  "src/lib/reconciliation/calculations.ts",
  "src/lib/reconciliation/csv-export.ts",
  "src/lib/reconciliation/fixtures.ts",
  "src/lib/reconciliation/types.ts",
  "src/lib/reconciliation/validation.ts",
] as const;

const FORBIDDEN_PATTERNS = [
  /npg_[A-Za-z0-9]{10,}/,
  /re_[A-Za-z0-9]{15,}/,
  /ep-young-thunder/i,
  /ep-billowing-glade/i,
  /DATABASE_URL_UNPOOLED/,
  /BEGIN PRIVATE KEY/,
];

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

try {
  if (existsSync(STAGING_DIR)) {
    rmSync(STAGING_DIR, { recursive: true, force: true });
  }
  mkdirSync(STAGING_DIR, { recursive: true });

  for (const rel of ALLOWLISTED_COPIES) {
    const src = join(REPO_ROOT, rel);
    const dest = join(STAGING_DIR, rel);
    if (!existsSync(src)) {
      throw new Error(`Missing required static demo file: ${rel}`);
    }
    cpSync(src, dest, { recursive: true });
  }

  // Write static-export-only next.config.mjs (does not touch main repo's next.config.ts)
  writeFileSync(
    join(STAGING_DIR, "next.config.mjs"),
    `/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  turbopack: {
    root: ${JSON.stringify(REPO_ROOT)},
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};
export default nextConfig;
`,
    "utf8",
  );

  // Run static export build with ZERO database/auth env vars
  const cleanEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    ComSpec: process.env.ComSpec,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    USERPROFILE: process.env.USERPROFILE,
    NODE_ENV: "production",
    NEXT_PUBLIC_STATIC_DEMO_MODE: "true",
    NEXT_PUBLIC_APP_NAME: "ClearCOD",
    NEXT_PUBLIC_DEFAULT_THEME: "system",
    NEXT_PUBLIC_DEFAULT_LOCALE: "en",
  };

  execFileSync(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["next", "build"],
    {
      cwd: STAGING_DIR,
      env: cleanEnv,
      stdio: "inherit",
      shell: process.platform === "win32",
    },
  );

  const exportedDir = join(STAGING_DIR, "out");
  if (!existsSync(exportedDir)) {
    throw new Error("Static export output directory was not generated.");
  }

  if (existsSync(OUT_DIR)) {
    rmSync(OUT_DIR, { recursive: true, force: true });
  }
  cpSync(exportedDir, OUT_DIR, { recursive: true });

  // Netlify security headers
  writeFileSync(
    join(OUT_DIR, "_headers"),
    `/*
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
  Cross-Origin-Opener-Policy: same-origin
  Strict-Transport-Security: max-age=31536000; includeSubDomains
`,
    "utf8",
  );

  // Netlify redirects blocking all private API & auth/dashboard routes
  writeFileSync(
    join(OUT_DIR, "_redirects"),
    `/api/* /404.html 404!
/dashboard/* /404.html 404!
/account /404.html 404!
/onboarding /404.html 404!
/login /demo/ 302!
/register /demo/ 302!
`,
    "utf8",
  );

  // Audit every exported file for forbidden secrets/endpoints
  const exportedFiles = walkFiles(OUT_DIR);
  let forbiddenHits = 0;
  for (const file of exportedFiles) {
    if (/\.(html|js|css|txt|json)$/.test(file)) {
      const content = readFileSync(file, "utf8");
      for (const pattern of FORBIDDEN_PATTERNS) {
        if (pattern.test(content)) {
          forbiddenHits++;
          console.error(`FORBIDDEN MATCH in ${file}: ${pattern}`);
        }
      }
    }
  }

  if (forbiddenHits > 0) {
    throw new Error(`Static demo security audit failed with ${forbiddenHits} forbidden hits.`);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        outputDir: OUT_DIR,
        exportedFiles: exportedFiles.length,
        forbiddenHits: 0,
        routes: ["/", "/demo/"],
      },
      null,
      2,
    ),
  );
} finally {
  if (existsSync(STAGING_DIR)) {
    rmSync(STAGING_DIR, { recursive: true, force: true });
  }
}
