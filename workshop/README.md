# Credora â€” Shop Credit & Payment Tracker

Responsive React + TypeScript + Tailwind frontend and Laravel API modules for a shop credit ledger. The purchase workflow supports multiple material rows (material name, quantity, unit, unit cost and purchased date), automatic line and purchase totals, installment payments and remaining balances.

## This update

- Registration accepts **email or phone number**. The contact is verified with a six-digit OTP before the user account is created.
- Login accepts the same email or phone identifier plus password.
- Forgot-password flow works through an email or SMS OTP, then a short-lived one-time reset token.
- OTPs are hashed in the database, expire after 10 minutes, and allow at most five verification attempts.
- Ethiopian phone formats `09XXXXXXXX`, `9XXXXXXXX`, `2519XXXXXXXX` and `+2519XXXXXXXX` are normalized to E.164.
- Email delivery uses Laravel Mail/SMTP. SMS uses a documented provider adapter; configure a real SMS gateway before phone OTP can deliver.
- Authenticated session uses Laravel Sanctum bearer tokens. The frontend checks the token on reload and revokes it on sign out.
- The brand palette uses the requested dark green, primary green, pale green, neutral surface and status colors.
- English, Amharic and Afaan Oromoo are available on the authentication UI and existing application UI.

## Project structure

```text
frontend/   React 18, TypeScript, Vite, Tailwind, responsive UI
backend/    Laravel API controllers, models, routes, migrations and OTP delivery adapter
```

## Frontend

Requirements: Node.js 20+ and npm.

```bash
cd frontend
copy .env.example .env
npm install
npm run dev
```

Set `VITE_API_URL` to your Laravel API base URL, normally `http://localhost:8000/api`.

## Backend setup â€” important

The `backend/` directory is a Laravel application **module/patch**, not a full Laravel framework distribution. It must be copied into a fresh Laravel API project. Follow [`backend/INSTALLATION.md`](backend/INSTALLATION.md) exactly.

Email OTP requires working SMTP credentials. Phone OTP requires a real SMS provider. The included adapter expects a Bearer-authenticated JSON gateway with `{ "to": "+2519...", "message": "...", "sender": "Credora" }`; most SMS vendors use different APIs, so adapt `backend/app/Services/OtpDelivery.php` to the chosen provider. No provider credentials were supplied with this project, so live email/SMS delivery cannot be verified from this package alone.

## Authentication API

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/auth/register/request-otp` | Start registration and send OTP |
| POST | `/api/auth/register/verify-otp` | Verify contact and create account |
| POST | `/api/auth/login` | Login with email or phone |
| POST | `/api/auth/password/request-otp` | Start password recovery |
| POST | `/api/auth/password/verify-otp` | Verify reset code |
| POST | `/api/auth/password/reset` | Set new password |
| GET | `/api/auth/me` | Validate current Sanctum token |
| POST | `/api/auth/logout` | Revoke current token |

## Verification status and limitations

- PHP syntax checks passed for all supplied backend PHP files.
- `npm install` timed out in this execution environment, so the frontend production build and browser flow could not be run here. Install dependencies on your computer and run `npm run build` to verify it locally.
- The backend modules require integration into a fresh Laravel project, database setup, migrations, Sanctum and mail/SMS configuration before API runtime tests can be performed.
- The current purchase/customer screens still use sample in-memory data. The purchase API foundation exists, but the frontend purchase screens are **not yet fully connected** to those APIs. Do not use this version for real customer financial records yet.
- This package cannot honestly be described as 100% production-ready or error-free until the full Laravel app, database, provider credentials, frontend integration and automated end-to-end tests have all been run in the target environment.

## Before production

1. Use HTTPS and a strong Laravel `APP_KEY`.
2. Configure real SMTP and SMS credentials and test both delivery channels.
3. Set exact CORS origins for the deployed frontend.
4. Run migrations and backend feature tests.
5. Wire customer/purchase/payment frontend modules to the authenticated API.
6. Add shop creation, staff management, authorization policies, audit trails and backups.
7. Run security, concurrency and financial calculation tests before entering real customer data.
