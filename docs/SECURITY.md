# Security Posture & Operations (Testnet Demo — Vercel + Neon)

Sellar currently runs on **Stellar Testnet** using simulated fiat rails (`tUSD`), on-screen OTP codes (`test_code`), and public throwaway demo wallets (`VITE_DEMO_WALLETS`). It is **not** cleared for real money or mainnet deployment.

## Implemented Testnet Controls

- **Server-side authorization:** Deny-by-default `@signed_in` decorator, `party_order()` membership checks, arbiter visibility restricted to `Disputed` / `Resolved` orders.
- **Session management:** SHA-256 hashed Bearer tokens in Postgres, single-use atomic challenge/OTP consumption, SEP-53 challenge timestamps/domain binding, and server-side revocation via `POST /api/auth/logout` (called automatically on sign-out).
- **Custodial signing guardrails (`api/sellar_api/easy.py`):** `check_transaction()` enforces single-operation calls to the escrow contract's allowlisted methods, rejects pre-signed envelopes, caps `tx.fee` at 2 XLM (placing an order costs about 0.3 on Testnet), requires an expiry within 10 minutes, validates `operation.auth` targets, and checks first `Address` argument ownership on `create_order` / `cancel` / `dispute`.
- **Rate limiting (Vercel + Neon):** Reuses the indexed `uses` table for daily limits (`code`, `account`, `payment`) and per-minute limits (`auth_challenge`, `auth_verify`, `sign`, `sync`, `terms`, `listing`, `order_write`) on Vercel (`api/sellar_api/limits.py`).
- **Database & storage:** Parameterized SQL throughout, `sslmode=require` enforced on Vercel, one cash-out at a time per email account's wallet, JPEG metadata stripping + `nosniff` + `default-src 'none'`, distinct-hash photo quota accounting.
- **HTTP security headers:** `vercel.json` sets `Content-Security-Policy`, `Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`. Flask adds `Cache-Control: no-store` by default on API responses and restricts CORS methods/headers.
- **Security logging:** `sellar.security` emits structured JSON events to stdout/stderr (captured by Vercel Runtime Logs) for auth, revocation, signing, payments, rate limits, denied access, and mutations. Tokens, OTP codes, emails, device secrets, private keys, signatures, XDRs, and raw IPs are stripped/hashed.
- **Pinned Python packages:** edit `api/requirements.in`, then run the command at the top of `api/requirements.txt`. Installs check every package's hash.
- **CI checks:** `.github/workflows/security.yml` runs `gitleaks` (with a custom Stellar `S...` seed rule), `npm audit`, `pip-audit`, Bandit SAST, `typecheck`, `vitest`, `pytest`, and `cargo test`. Weekly Dependabot updates are configured in `.github/dependabot.yml`.

## Vercel & Neon Checklist

- Store `DATABASE_URL`, `BLOB_READ_WRITE_TOKEN`, and `EASY_KEY` as **Sensitive** Production environment variables in Vercel. Never commit them to Git.
- Keep a secure offline backup of `EASY_KEY` (losing it permanently locks existing Testnet email accounts).
- Confirm Neon Point-in-Time Restore (PITR) is enabled for the project and test restoring to a branch periodically.
- Set `APP_DOMAIN` in Vercel if using a custom domain so SEP-53 challenges bind to it explicitly.
- Monitor Vercel Runtime Logs for `"event":"rate_limit"`, `"outcome":"denied"`, and `"event":"payment.result","status":"unknown"`.
- Remember to keep `VITE_DEMO_WALLETS` limited to throwaway Testnet keys only.

## Incident Response Quick Runbook

1. **Leaked `EASY_KEY` or abuse spike:** Remove or unset `EASY_KEY` in Vercel and redeploy to immediately disable custodial email accounts and test payments (`/api/auth/email`, `/api/account/sign`, `/api/payments` return `404`). Wallet-based escrow continues unaffected.
2. **Compromised demo wallet / arbiter:** Deploy fresh Testnet contracts (`node web/scripts/deploy.mjs testnet`), update Vercel config, and redeploy. (Disputes already need two of three arbiters, so one lost arbiter key can't decide alone.)
3. **Stuck `unknown` payment:** Check the Stellar Testnet explorer for the user wallet before issuing any manual retry; never blindly re-send an `unknown` payment.
4. **RPC outage:** API automatically falls back to saved DB state marked `fresh: false`; verify recovery once Soroban RPC returns healthy status.
5. **Rollback:** Promote the previous known-good Vercel deployment from the Vercel Dashboard.

## Required Before Mainnet / Real Money

- Remove on-screen `test_code` and `VITE_DEMO_WALLETS` completely; replace email demo auth with verified email/passkey delivery and MFA.
- Migrate custodial wallets to KMS/HSM with HKDF subkey separation, key versioning/rotation, and licensed fiat partners.
- Upgrade `contracts/escrow` to pull-based payouts (avoiding frozen-account transfer locks), full-hash order IDs (avoiding 48-bit collisions), updated dispute reputation accounting, followed by an independent smart-contract audit.
- Run a dynamic security scan against a staging copy.
