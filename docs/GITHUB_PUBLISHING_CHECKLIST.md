# ClearCOD GitHub Publishing Checklist

Review and confirm each item before pushing to a public or private GitHub repository:

## 1. Secret & Credential Hygiene (Verified)
- [x] `.env.local`, `.env.migration.local`, and `.env.dr.local` are excluded by `.gitignore` and untracked.
- [x] `git ls-files "*.env*" ".env*"` returns ONLY `.env.example` and `.env.migration.example` (placeholders only).
- [x] Complete Git history scan (`git log --all`) verified **0** commits containing `.env.local`/`.env.migration.local`/`.env.dr.local`, Neon `npg_` credentials, Upstash tokens, Resend `re_` keys, AWS keys, or PEM private keys.
- [x] `.tmp-email-capture/`, `.next/`, `node_modules/`, and `*.dump`/`*.pgdump`/`*.bak` are excluded from Git.
- [x] Portfolio screenshots in `docs/screenshots/` show ONLY public synthetic data (zero real emails, customer PII, or credentials).

## 2. Portfolio Presentation & Honesty (Verified)
- [x] Root `README.md` clearly identifies ClearCOD as a synthetic-data fintech portfolio prototype (not a commercially validated financial platform).
- [x] Zero fabricated live deployment URLs, customer metrics, or unverified courier claims.
- [x] All setup commands and test counts match actual verified repository output.

## 3. Owner Decisions Required Before Public Push
- [ ] **Software License:** Choose and add a `LICENSE` file (e.g., MIT, Apache-2.0, or All Rights Reserved / Proprietary) if publishing publicly — intentionally NOT added without project-owner approval.
- [ ] **Git Commit & Remote Push:** Review `git status` and `git diff`, create your final commit(s), and push to your chosen GitHub repository when ready.
- [ ] **GitHub Repository Settings:** Enable GitHub Secret Scanning, Push Protection, and Dependabot alerts on the remote repository.
