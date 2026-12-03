import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Clean Distributable Source Packager for ClearCOD v1.0.0.
 *
 * Strictly includes ONLY safe distributable source, migrations, scripts, tests,
 * docs, lockfile, and placeholder env examples.
 * Strictly excludes .git, .env*.local, .tmp-email-capture, .next, node_modules,
 * dist, dumps, logs, and scans every packaged text file for leaked secrets
 * before generating dist/clearcod-v1.0.0.zip.
 */

const ROOT = process.cwd();
const PKG = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
  version: string;
};
const VERSION = PKG.version || "1.0.0";
const DIST_DIR = path.join(ROOT, "dist");
const ZIP_PATH = path.join(DIST_DIR, `clearcod-v${VERSION}.zip`);

const ALLOWLISTED_ROOT_ENTRIES = [
  "src",
  "drizzle",
  "scripts",
  "tests",
  "docs",
  "public",
  "package.json",
  "package-lock.json",
  "next.config.ts",
  "tsconfig.json",
  "drizzle.config.ts",
  "eslint.config.mjs",
  "postcss.config.mjs",
  ".env.example",
  ".env.migration.example",
  ".gitignore",
  "README.md",
  "CHANGELOG.md",
] as const;

const FORBIDDEN_FILENAMES = new Set([
  ".env",
  ".env.local",
  ".env.migration.local",
  ".env.dr.local",
  ".git",
  ".next",
  "node_modules",
  ".tmp-email-capture",
  "dist",
]);

const SECRET_PATTERNS: readonly { readonly name: string; readonly re: RegExp }[] = [
  { name: "neon_cred_url", re: /postgresql:\/\/[^:\s]+:npg_[A-Za-z0-9_-]{8,}/i },
  { name: "upstash_real_token", re: /UPSTASH_REDIS_REST_TOKEN=[A-Za-z0-9=_-]{20,}/ },
  { name: "resend_real_key", re: /RESEND_API_KEY=re_[A-Za-z0-9]{20,}/ },
  { name: "aws_access_key", re: /AKIA[0-9A-Z]{16}/ },
  { name: "pem_private_key", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (FORBIDDEN_FILENAMES.has(entry.name)) {
      throw new Error(`Forbidden entry detected in staging directory: ${entry.name}`);
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function main() {
  mkdirSync(DIST_DIR, { recursive: true });
  if (existsSync(ZIP_PATH)) {
    rmSync(ZIP_PATH, { force: true });
  }

  const stageParent = mkdtempSync(path.join(os.tmpdir(), "clearcod-release-"));
  const stageRoot = path.join(stageParent, `clearcod-v${VERSION}`);
  mkdirSync(stageRoot, { recursive: true });

  try {
    for (const rel of ALLOWLISTED_ROOT_ENTRIES) {
      const srcPath = path.join(ROOT, rel);
      if (!existsSync(srcPath)) continue;
      cpSync(srcPath, path.join(stageRoot, rel), {
        recursive: true,
        filter: (p) => {
          const base = path.basename(p);
          if (FORBIDDEN_FILENAMES.has(base)) return false;
          if (/\.(dump|pgdump|bak|log|tsbuildinfo)$/i.test(base)) return false;
          return true;
        },
      });
    }

    const stagedFiles = walkFiles(stageRoot);
    let scannedTextFiles = 0;
    for (const file of stagedFiles) {
      if (/\.(png|jpg|jpeg|webp|ico|woff2?)$/i.test(file)) continue;
      const content = readFileSync(file, "utf8");
      scannedTextFiles++;
      for (const pat of SECRET_PATTERNS) {
        if (pat.re.test(content)) {
          throw new Error(
            `Secret pattern "${pat.name}" detected in staged file: ${path.relative(stageRoot, file)}`,
          );
        }
      }
    }

    // Create clean ZIP archive (Windows PowerShell Compress-Archive or zip on POSIX)
    if (process.platform === "win32") {
      execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `Compress-Archive -Path '${stageRoot}' -DestinationPath '${ZIP_PATH}' -Force`,
        ],
        { stdio: "pipe" },
      );
    } else {
      execFileSync("zip", ["-rq", ZIP_PATH, `clearcod-v${VERSION}`], {
        cwd: stageParent,
        stdio: "pipe",
      });
    }

    const sizeKb = Math.round((statSync(ZIP_PATH).size / 1024) * 10) / 10;
    console.log(
      JSON.stringify(
        {
          ok: true,
          version: VERSION,
          packagePath: ZIP_PATH,
          sizeKb,
          totalFiles: stagedFiles.length,
          scannedTextFiles,
          secretsFound: 0,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(stageParent, { recursive: true, force: true });
  }
}

main();
