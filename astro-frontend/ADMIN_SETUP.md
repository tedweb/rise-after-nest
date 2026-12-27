# Admin Backend Setup Guide (Phase 1)

This guide covers local development and production Cloudflare setup for the Rise After Nest operations backend under `/admin` and `/api/admin`.

## What Phase 1 includes

- **Hybrid Astro + Cloudflare Worker deployment:** All public marketing pages stay statically prerendered in `dist/client`. Only `/admin/*` and `/api/admin/*` run on demand in the Worker, while `run_worker_first` intercepts `/journal*` and `/blog/*` to apply instant D1 post-visibility overrides.
- **Unified Roles & RBAC:** Each role maps strictly 1-to-1 (`alias@riseafternest.com` → single personal email) and grants per-section admin permissions (`email_roles`, `posts`, `inbox`, `subscribers`, `media`, `site_ops`).
- **Cloudflare Access Auth:** Edge authentication with RS256 JWT verification inside Astro middleware, plus a bootstrap super-admin env var (`ADMIN_BOOTSTRAP_EMAILS`) so you can never lock yourself out.
- **Inbound Role-Based Email Routing:** Exported `email()` handler on `src/worker.ts` routes mail via D1, relays verified mail via Cloudflare Email Sending (`EMAIL` binding) with `[Rise After Nest · <Role>]` subject prefixes and `Reply-To` set to the original sender (falling back to raw `message.forward()` if needed), rejects unmapped/unassigned/unverified/disabled addresses with SMTP errors, and logs metadata only (never email bodies).
- **Automated Destination Verification:** Calls Cloudflare's Email Routing Destination Addresses API when a target email is assigned or updated in `/admin/roles/`.
- **Instant Reversible Post Hiding:** Toggling Hide/Restore in `/admin/posts/` hides any Sanity or Markdown story from `/journal/` and returns HTTP `404` on `/blog/[slug]/` without waiting for a rebuild.

---

## 1. Local Development

From `astro-frontend/`:

```sh
# 1. Create local dev vars (never commit .dev.vars)
cp .dev.vars.example .dev.vars

# 2. Apply the D1 migration to your local Wrangler database
npx wrangler d1 migrations apply rise-after-nest-db --local

# 3. Start the dev server
npm run dev
```

Visit `http://localhost:4321/admin/`. When `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are unset and the hostname is `localhost` or `127.0.0.1`, middleware accepts `DEV_ADMIN_EMAIL` as a local-only identity (with a visible **LOCAL DEV AUTH** banner).

To exercise the production D1 + Worker runtime locally after building:

```sh
npm run build
npx wrangler dev
```

---

## 2. Production Cloudflare Setup

### A. Create the D1 Database & Apply Migrations

From `astro-frontend/`:

```sh
npx wrangler d1 create rise-after-nest-db
```

Copy the returned `database_id` into `astro-frontend/wrangler.jsonc`, replacing `00000000-0000-0000-0000-000000000000`, then apply the schema remotely:

```sh
npx wrangler d1 migrations apply rise-after-nest-db --remote
```

### B. Configure Worker Secrets

Never commit secrets to Git. Set each value with Wrangler from `astro-frontend/`:

```sh
npx wrangler secret put ADMIN_BOOTSTRAP_EMAILS   # e.g. doug@example.com,tara@example.com
npx wrangler secret put CF_ACCESS_TEAM_DOMAIN    # e.g. yourteam.cloudflareaccess.com
npx wrangler secret put CF_ACCESS_AUD            # AUD tag from your Access application
npx wrangler secret put CF_ACCOUNT_ID            # Cloudflare Account ID
npx wrangler secret put CF_API_TOKEN             # Scoped API token (see below)
```

For `CF_API_TOKEN`, create a **User API Token** (**My Profile** → **API Tokens** → **Create Token**, *not* Account API Tokens) with the narrowest required scope:
- **Account** → **Email Routing Addresses** → **Edit** (scoped to this account)

### C. Protect `/admin` and `/api/admin` with Cloudflare Access

1. In the Cloudflare Dashboard, open **Zero Trust** → **Access** → **Applications** → **Add an application** → **Self-hosted**.
2. Add two application paths (or two apps pointing to the same policy):
   - `riseafternest.com/admin*`
   - `riseafternest.com/api/admin*`
3. Choose your allowed identity provider(s) (e.g., One-time PIN by email, Google, or GitHub).
4. Add an **Allow** policy covering the personal email addresses that should be able to sign in (fine-grained section permissions are then enforced in D1 by the Worker).
5. Copy the application's **Audience (AUD) Tag** and your **Team Domain** (`<team>.cloudflareaccess.com`) into `CF_ACCESS_AUD` and `CF_ACCESS_TEAM_DOMAIN`.

> **Important:** Do **not** put `DEV_ADMIN_EMAIL` in production secrets. Even if accidentally set, middleware refuses `DEV_ADMIN_EMAIL` on any non-localhost hostname.

### D. Enable Inbound Email Routing Catch-All

1. In Cloudflare Dashboard, open the `riseafternest.com` zone → **Email** → **Email Routing**.
2. Ensure MX/SPF DNS records are enabled.
3. Under **Routing Rules** → **Catch-all address**:
   - **Action:** **Send to a Worker**
   - **Destination:** `rise-after-nest`
   - **Status:** **Active**
4. Deploy the Worker (`npm run deploy` or push to your connected Git branch for Workers Builds).
5. Visit `https://riseafternest.com/admin/roles/`, create your first role (e.g., **Admin** → `admin@riseafternest.com` → your personal email), click the verification link Cloudflare emails you, then click **Sync Verification Status**.

### E. Verify End-to-End

- Send a test email to `admin@riseafternest.com` and confirm delivery plus a `forwarded` row in **Recent Inbound Email Log**.
- Send a test email to `unknown-test@riseafternest.com` and confirm SMTP rejection plus a `rejected_unmapped` row in the log.
- Visit `/admin/posts/`, hide a test story, verify `/journal/` omits its card and `/blog/<slug>/` returns `404`, then click **Restore**.

---

## 3. Running Tests

```sh
npm test --workspace astro-frontend
npm run test:markdown --workspace astro-frontend
```

`tests/admin-backend.test.mjs` covers Cloudflare Access JWT validation, unified RBAC permissions, inbound email routing & metadata logging, and instant post-visibility filtering.
