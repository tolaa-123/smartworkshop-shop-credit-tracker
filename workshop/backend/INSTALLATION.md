# Laravel API installation and connection

This `backend/` folder contains Laravel application files (controllers, models, routes, config and migrations) to copy into a fresh Laravel API project. It is **not** a complete Laravel framework distribution and does not include `vendor/`.

## 1. Create the Laravel project

Use PHP 8.2+, Composer, and MySQL. In a terminal outside this folder:

```bash
composer create-project laravel/laravel credora-api
cd credora-api
php artisan install:api
```

Copy the contents of this package's `backend/` folder into the matching paths in `credora-api/`, merging folders and replacing `routes/api.php` and `app/Models/User.php` with the supplied versions. Ensure `config/sms.php` is copied.

## 2. Configure MySQL and delivery providers

Set `DB_*` in `.env`. Also configure a real SMTP service for email OTP. For phone OTP, set `SMS_API_URL`, `SMS_API_TOKEN`, and `SMS_SENDER`.

The included SMS adapter expects a Bearer-authenticated JSON endpoint receiving `{ "to": "+2519...", "message": "...", "sender": "Credora" }`. SMS providers have different APIs; adapt `app/Services/OtpDelivery.php` to the chosen Ethiopian SMS provider's exact API contract. Without valid SMTP/SMS credentials, OTP delivery intentionally fails rather than pretending a code was sent.

Set the frontend origin in `config/cors.php` (or the Laravel CORS configuration) to `http://localhost:5173` and allow `Content-Type`, `Accept`, and `Authorization` headers. For local API development, Sanctum bearer tokens are used.

## 3. Run migrations and API

```bash
php artisan migrate
php artisan serve --host=127.0.0.1 --port=8000
```

Set `VITE_API_URL=http://localhost:8000/api` in `frontend/.env` (copy from `.env.example`), then run the frontend.

## 4. Authentication endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/auth/register/request-otp` | Request email/SMS registration OTP |
| POST | `/api/auth/register/verify-otp` | Verify OTP and create account |
| POST | `/api/auth/login` | Sign in using email or phone + password |
| POST | `/api/auth/password/request-otp` | Request password-reset OTP |
| POST | `/api/auth/password/verify-otp` | Verify reset OTP and obtain short-lived reset token |
| POST | `/api/auth/password/reset` | Set a new password |
| POST | `/api/auth/logout` | Revoke current Sanctum token (Bearer token required) |

Phone numbers are normalized to E.164 for Ethiopia (`09XXXXXXXX`, `9XXXXXXXX`, `2519XXXXXXXX`, or `+2519XXXXXXXX`). Other international phone numbers must already be in E.164 format.

## Security behavior

- OTPs are 6 digits, stored hashed, expire after 10 minutes, and allow at most 5 verification attempts.
- Passwords require at least 8 characters and are hashed by Laravel's `hashed` cast.
- Password-reset responses do not reveal whether an account exists.
- Reset tokens are random, stored hashed, expire with the OTP and can be used once.
- Registration does not create the user until the contact is verified.
- Authentication routes are rate-limited. Increase or decrease limits only after reviewing abuse risk.

## Important deployment notes

- Use HTTPS in production and set a strong `APP_KEY`.
- Configure a real SMTP provider and a real SMS provider before testing delivery end-to-end.
- Configure CORS for the exact deployed frontend domain; do not use `*` with credentials.
- Add monitoring, backups, queue-based delivery and a provider-specific SMS adapter before production use.
- Run `php artisan test` and integration tests against the real SMTP/SMS sandbox before launch.
- Existing purchase APIs still need to be wired to the frontend and protected by policies; the current frontend purchase data remains demo data. Do not store real customer financial records until that integration and its tests are completed.

## Buyer receipts and shop-side purchase confirmations (added)

Each customer record now supports `email`, `phone`, and `notification_channel` (`email` or `sms`). The selected channel is used for buyer purchase and payment receipts. For email receipts, save a valid customer email and configure SMTP. For SMS receipts, save a phone number and configure the SMS gateway described above. A missing contact or provider failure is recorded as a failed delivery; the API does not claim that a message was delivered.

The shop also receives a confirmation: SMS to the shop phone (if present) and email to each linked shop user with an email address. Delivery attempts are stored in `purchase_notifications` and can be inspected with:

`GET /api/shops/{shopId}/purchases/{purchaseId}/notifications`

Customer endpoints:

- `GET /api/shops/{shopId}/customers`
- `POST /api/shops/{shopId}/customers` with `{ "name": "Buyer", "phone": "+2519...", "email": "buyer@example.com", "notification_channel": "sms" }`. The selected channel requires its matching contact field.

Purchase creation and payment recording now attempt a receipt to the buyer and confirmation to the shop. The message includes receipt number, purchase date, every material line (quantity, unit, unit cost and line total), total purchase amount, total paid and remaining balance. Payment receipts show the updated cumulative totals. `notifications` in the API response reports each attempt as `accepted` or `failed`; `accepted` means the provider accepted the request, not confirmed handset/email inbox delivery.

Run `php artisan migrate` after copying these files. For SMS, the generic adapter is provider-dependent: configure a compatible gateway or adapt `app/Services/PurchaseReceiptDelivery.php` and `app/Services/OtpDelivery.php` to your Ethiopian provider's API. The web UI still uses demonstration data for purchase/customer/payment workflows and must be connected to these endpoints before the complete product can be used end-to-end.
