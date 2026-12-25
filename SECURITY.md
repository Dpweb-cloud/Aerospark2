# AeroSpark Security Checklist & Prevention Guide

## 1. Protections Implemented in Code

- **Secrets Hygiene (`.gitignore` & `.env.example`)**
  - `.gitignore` now ignores `.env` and `.env.*` (while keeping `.env.example` as a safe template).
  - `.env.example` no longer contains real MySQL or Gmail App Password credentials.
  - Removed hardcoded `NASA_API_KEY` fallback in `src/app/api/space-news/route.ts` (uses `DEMO_KEY` fallback).
  - Removed insecure production `JWT_SECRET` fallback in `src/lib/auth.ts` (enforces `>= 32` char `JWT_SECRET` in production).

- **IP Blocking & Rate Limiting (`src/lib/security.ts`, `src/proxy.ts`)**
  - Static IP blocklist via `BLOCKED_IPS` environment variable (comma-separated IPs).
  - Dynamic automatic IP banning when an IP repeatedly exceeds rate limits or triggers form honeypots.
  - Global `/api/*` rate limit (60 requests/minute per IP).
  - Strict `/api/contact` rate limit (3 requests/15 minutes per IP; auto-bans IP for 24 hours on abuse).
  - Honeypot field (`website`) on Contact & Consultation forms (`consultation-client.tsx`, `contact-client.tsx`, `consultation-modal.tsx`) that silently drops bot submissions and bans the offending IP for 24 hours.

- **Email & Auth Hardening (`src/app/api/contact/route.ts`, `src/app/actions/authActions.ts`)**
  - Strict email format validation (`isValidEmail`) to prevent malformed addresses from causing Gmail `mailer-daemon@googlemail.com` bounce-backs.
  - Email header injection prevention (`sanitizeHeaderValue`) and HTML/XSS escaping (`escapeHtml`) in email templates.
  - Per-IP and per-email rate limits + 2-minute email resend cooldown on `signUpAction` and `loginAction`.
  - Cryptographically secure 6-digit OTP generation (`crypto.randomInt`) and brute-force protection on `verifyCodeAction`.
  - Public `signUpAction` blocks `ADMIN` role self-registration and enforces minimum 8-character passwords.

- **Access Control & HTTP Security Headers (`src/proxy.ts`, `dashboardActions.ts`, `userActions.ts`)**
  - `adminDeleteUserAction` and `getUsers` now strictly enforce `ADMIN` role verification (and `getUsers` excludes password hashes).
  - Security headers added to all responses: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, `X-DNS-Prefetch-Control: off`, and `Strict-Transport-Security` (in production).

---

## 2. Immediate Manual Actions Required (Account & GitHub)

1. **Revoke & Rotate Exposed Credentials**
   - **Gmail**: Go to Google Account → **Security** → **App passwords** and delete the exposed App Password for `dvparekh71@gmail.com` / `devparekh71@gmail.com`. Check Gmail **Sent** mail for any unauthorized messages.
   - **MySQL**: Change the password for `u870345634_asutosh` in Hostinger hPanel and update `DATABASE_URL` in `.env.local` and your hosting dashboard.
   - **JWT Secret**: Set a strong random 32+ character `JWT_SECRET` in `.env.local` and your hosting environment variables.

2. **GitHub Security Settings (Prevent Future Leaks & Vulnerabilities)**
   - Enable **Secret scanning** & **Push protection** in GitHub Repo → **Settings** → **Code security and analysis**.
   - Enable **Dependabot alerts** & **Dependabot security updates** in GitHub Repo → **Settings** → **Code security and analysis**.
   - If `.env.example` with real credentials was already pushed to a public GitHub repo, rotating the passwords (step 1) invalidates the leaked history.
