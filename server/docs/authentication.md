# KrikBuzz Live — Authentication & RBAC

Phase 3 implements JWT-based authentication, bcrypt password hashing, rate limiting, role-based access control (RBAC), and secure CLI admin provisioning.

---

## 1. API Contract

### Signup — `POST /api/auth/signup`
Public registration **always** assigns `role: "FAN"`. Any `role` field sent in the request body is ignored.

**Request:**
```json
{
  "name": "Aastha",
  "email": "aastha@example.com",
  "password": "SecurePassword123"
}
```

**Success (`201 Created`):**
```json
{
  "token": "JWT_TOKEN",
  "user": {
    "id": "...",
    "name": "Aastha",
    "email": "aastha@example.com",
    "role": "FAN"
  }
}
```

**Errors:**
- `400 VALIDATION_ERROR` — invalid name (2–80 chars), email, password (< 8 chars or > 72 UTF-8 bytes).
- `409 EMAIL_ALREADY_EXISTS` — email already registered (enforced atomically via PostgreSQL unique constraint `P2002`).
- `429 RATE_LIMITED` — exceeded 10 signup requests per 15 minutes per IP.

### Login — `POST /api/auth/login`

**Request:**
```json
{
  "email": "aastha@example.com",
  "password": "SecurePassword123"
}
```

**Success (`200 OK`):**
```json
{
  "token": "JWT_TOKEN",
  "user": {
    "id": "...",
    "name": "Aastha",
    "email": "aastha@example.com",
    "role": "FAN"
  }
}
```

**Errors:**
- `400 VALIDATION_ERROR` — missing/invalid email or empty password.
- `401 INVALID_CREDENTIALS` — generic message for both unknown email and wrong password.
- `429 RATE_LIMITED` — exceeded 15 login requests per 15 minutes per IP.

---

## 2. Security Controls

- **Password hashing:** `bcrypt` (`BCRYPT_SALT_ROUNDS`, default `12`, allowed `10–15`). Signup validates UTF-8 byte length `<= 72` because bcrypt silently truncates longer inputs.
- **Timing mitigation:** On login with an unknown email, [`verifyPassword`](../src/utils/password.js) still runs `bcrypt.compare` against a dummy hash.
- **Email normalization:** [`normalizeEmail`](../src/utils/email.js) trims and lowercases all emails before validation, lookup, and storage.
- **JWT configuration:** [`src/utils/jwt.js`](../src/utils/jwt.js) explicitly pins `HS256` on both sign and verify (preventing algorithm-confusion attacks), stores minimal claims (`{ sub, role }`), and enforces `JWT_SECRET` length `>= 32` characters at startup.
- **Expiration:** Configurable via `JWT_EXPIRES_IN` (default `24h`).
- **Response safety:** Services use an explicit `SAFE_USER_SELECT` (`id`, `name`, `email`, `role`) so `password` hashes never leave the service layer.

---

## 3. Authentication & Authorization Middleware

Authentication and authorization are intentionally separated in [`src/middleware/auth.js`](../src/middleware/auth.js):

- **`requireAuth`** — Extracts `Authorization: Bearer <token>`, verifies JWT signature & expiration, loads the current user from PostgreSQL (`SAFE_USER_SELECT`), attaches `req.user`, or returns `401` (`UNAUTHORIZED`, `INVALID_TOKEN`, or `TOKEN_EXPIRED`).
- **`requireRole(...allowedRoles)`** — Checks `req.user.role` against allowed roles; returns `401` if unauthenticated or `403 FORBIDDEN` if insufficient role.

Example usage in future routes:
```js
router.post('/matches/:id/balls', requireAuth, requireRole('ADMIN'), addBall);
```

---

## 4. Secure Admin Provisioning

No public admin signup endpoint or default credentials exist. Use the CLI script [`src/scripts/provisionAdmin.js`](../src/scripts/provisionAdmin.js):

### Interactive (recommended — password input is masked)
```powershell
cd D:\Desktop\Projects\KrikBuzz\server
npm run admin:provision
```

### Non-interactive (via one-time environment variables)
```powershell
$env:ADMIN_NAME="Admin Name"
$env:ADMIN_EMAIL="admin@yourdomain.com"
$env:ADMIN_PASSWORD="StrongUniquePassword123!"
npm run admin:provision
Remove-Item Env:ADMIN_PASSWORD
```

Safety guarantees:
- Hashes the password with `bcrypt` before inserting.
- If the email already belongs to an `ADMIN`, exits cleanly with no changes.
- If the email already belongs to a `FAN`, refuses to modify it unless `--promote` is explicitly passed (`npm run admin:provision -- --promote`).
- Never logs or stores plaintext passwords.

---

## 5. Module Map

| File | Responsibility |
| :--- | :--- |
| `src/config/env.js` | Validates `JWT_SECRET` (≥ 32 chars), `JWT_EXPIRES_IN`, `BCRYPT_SALT_ROUNDS`. |
| `src/utils/email.js` | Trims and lowercases emails consistently. |
| `src/utils/password.js` | `bcrypt` hashing, verification, and dummy-hash timing mitigation. |
| `src/utils/jwt.js` | HS256 JWT signing and verification helpers. |
| `src/validators/auth.validator.js` | Validates signup/login payloads and strips unexpected fields (including `role`). |
| `src/services/auth.service.js` | Business logic for signup, login, and safe user lookup. |
| `src/controllers/auth.controller.js` | Thin HTTP handlers matching the `{ token, user }` contract. |
| `src/middleware/auth.js` | `requireAuth` and `requireRole` middleware. |
| `src/middleware/rateLimiters.js` | `signupLimiter` and `loginLimiter`. |
| `src/routes/auth.routes.js` | Mounts `/api/auth/signup` and `/api/auth/login`. |
| `src/scripts/provisionAdmin.js` | Safe one-time CLI admin provisioning script. |
