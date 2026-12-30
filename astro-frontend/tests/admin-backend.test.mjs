import assert from "node:assert/strict";
import test from "node:test";
import {
  ADMIN_PERMISSIONS,
  normalizeAliasLocalPart,
  isValidAliasLocalPart,
  parsePermissions,
} from "../src/lib/admin-types.ts";
import {
  authenticateRequest,
  clearJwksCache,
  hasPermission,
  resolveAdminUser,
  verifyAccessJwt,
  verifySameOrigin,
} from "../src/lib/auth.ts";
import {handleInboundEmail} from "../src/lib/email-router.ts";
import {
  ensureDestinationVerification,
  syncAllRolesVerification,
} from "../src/lib/cloudflare-email-api.ts";
import {
  extractBlogSlug,
  filterHiddenJournalCards,
  getHiddenPostSlugs,
  hidePost,
  isJournalPath,
  isPostHidden,
  listHiddenPosts,
  restorePost,
} from "../src/lib/post-visibility.ts";
import {
  filterHiddenCardsFromHtml,
  getHiddenRoutePaths,
  hideRoute,
  isProtectedRoute,
  isRouteHidden,
  listHiddenRoutes,
  normalizeRoutePath,
  restoreRoute,
} from "../src/lib/route-visibility.ts";
import {
  decodeUtf8Base64,
  deleteGitHubMarkdownPost,
  encodeUtf8Base64,
  isValidIsoDateOrDatetime,
  parseMarkdownPost,
  saveGitHubMarkdownPost,
  serializeMarkdownPost,
} from "../src/lib/github-content-api.ts";
import {buildSiteExplorerTree} from "../src/lib/site-map.ts";
import {
  createContactSubmission,
  deleteContactSubmission,
  getContactSubmissionCounts,
  listContactSubmissions,
  updateContactNotificationResult,
  updateContactSubmissionStatus,
  validateContactInput,
} from "../src/lib/contact-repo.ts";
import {parseAllowedHostnames, verifyTurnstileToken} from "../src/lib/turnstile.ts";
import {
  createRole,
  deleteRole,
  getRoleById,
  listEmailLogs,
  listRoles,
  updateRole,
  updateRoleVerification,
} from "../src/lib/roles-repo.ts";

/**
 * Lightweight in-memory fake D1 matching the parameterized SQL statements
 * issued by roles-repo.ts, auth.ts, and post-visibility.ts.
 */
function createFakeD1() {
  const roles = new Map();
  const emailLogs = [];
  const hiddenPosts = new Map();
  const hiddenRoutes = new Map();
  const contactSubmissions = new Map();

  function exec(sql, params) {
    const q = sql.replace(/\s+/g, " ").trim();

    if (q.startsWith("INSERT INTO roles")) {
      const [
        id,
        name,
        alias_local_part,
        target_email,
        verification_status,
        forwarding_enabled,
        permissions_json,
        created_at,
        updated_at,
      ] = params;
      for (const existing of roles.values()) {
        if (existing.name === name) throw new Error("UNIQUE constraint failed: roles.name");
        if (existing.alias_local_part === alias_local_part) {
          throw new Error("UNIQUE constraint failed: roles.alias_local_part");
        }
      }
      roles.set(id, {
        id,
        name,
        alias_local_part,
        target_email,
        cf_destination_id: null,
        verification_status,
        verification_error: null,
        verification_checked_at: null,
        forwarding_enabled,
        permissions_json,
        created_at,
        updated_at,
      });
      return {results: [], success: true, meta: {changes: 1}};
    }

    if (q === "SELECT * FROM roles ORDER BY name ASC") {
      const results = [...roles.values()].sort((a, b) => a.name.localeCompare(b.name));
      return {results, success: true};
    }

    if (q === "SELECT * FROM roles WHERE id = ?") {
      const row = roles.get(params[0]);
      return {results: row ? [row] : [], success: true};
    }

    if (q === "SELECT * FROM roles WHERE alias_local_part = ?") {
      const row = [...roles.values()].find(r => r.alias_local_part === params[0]);
      return {results: row ? [row] : [], success: true};
    }

    if (q.startsWith("SELECT id, name, alias_local_part, permissions_json FROM roles WHERE LOWER(target_email) = ?")) {
      const target = String(params[0]).toLowerCase();
      const results = [...roles.values()]
        .filter(r => r.target_email && r.target_email.toLowerCase() === target)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(r => ({
          id: r.id,
          name: r.name,
          alias_local_part: r.alias_local_part,
          permissions_json: r.permissions_json,
        }));
      return {results, success: true};
    }

    if (q.startsWith("UPDATE roles SET name = ?")) {
      const [
        name,
        alias_local_part,
        target_email,
        cf_destination_id,
        verification_status,
        verification_error,
        verification_checked_at,
        forwarding_enabled,
        permissions_json,
        updated_at,
        id,
      ] = params;
      const existing = roles.get(id);
      if (!existing) return {results: [], success: true, meta: {changes: 0}};
      for (const other of roles.values()) {
        if (other.id === id) continue;
        if (other.name === name) throw new Error("UNIQUE constraint failed: roles.name");
        if (other.alias_local_part === alias_local_part) {
          throw new Error("UNIQUE constraint failed: roles.alias_local_part");
        }
      }
      roles.set(id, {
        ...existing,
        name,
        alias_local_part,
        target_email,
        cf_destination_id,
        verification_status,
        verification_error,
        verification_checked_at,
        forwarding_enabled,
        permissions_json,
        updated_at,
      });
      return {results: [], success: true, meta: {changes: 1}};
    }

    if (q.startsWith("UPDATE roles SET cf_destination_id = ?")) {
      const [cf_destination_id, verification_status, verification_error, checkedAt, updatedAt, id] = params;
      const existing = roles.get(id);
      if (!existing) return {results: [], success: true, meta: {changes: 0}};
      roles.set(id, {
        ...existing,
        cf_destination_id,
        verification_status,
        verification_error,
        verification_checked_at: checkedAt,
        updated_at: updatedAt,
      });
      return {results: [], success: true, meta: {changes: 1}};
    }

    if (q === "DELETE FROM roles WHERE id = ?") {
      const existed = roles.delete(params[0]);
      return {results: [], success: true, meta: {changes: existed ? 1 : 0}};
    }

    if (q.startsWith("INSERT INTO email_logs")) {
      const [
        id,
        from_address,
        to_address,
        role_id,
        role_name,
        target_email,
        subject,
        status,
        error_message,
        created_at,
      ] = params;
      emailLogs.push({
        id,
        from_address,
        to_address,
        role_id,
        role_name,
        target_email,
        subject,
        status,
        error_message,
        created_at,
      });
      return {results: [], success: true, meta: {changes: 1}};
    }

    if (q === "SELECT * FROM email_logs ORDER BY created_at DESC LIMIT ?") {
      const limit = Number(params[0]);
      const results = [...emailLogs]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, limit);
      return {results, success: true};
    }

    if (q.startsWith("INSERT INTO hidden_posts")) {
      const [slug, reason, hidden_by, hidden_at] = params;
      hiddenPosts.set(slug, {slug, reason, hidden_by, hidden_at});
      return {results: [], success: true, meta: {changes: 1}};
    }

    if (q === "SELECT slug, reason, hidden_by, hidden_at FROM hidden_posts ORDER BY hidden_at DESC") {
      const results = [...hiddenPosts.values()].sort((a, b) => b.hidden_at.localeCompare(a.hidden_at));
      return {results, success: true};
    }

    if (q === "SELECT slug FROM hidden_posts") {
      const results = [...hiddenPosts.values()].map(r => ({slug: r.slug}));
      return {results, success: true};
    }

    if (q === "SELECT slug FROM hidden_posts WHERE slug = ?") {
      const row = hiddenPosts.get(params[0]);
      return {results: row ? [{slug: row.slug}] : [], success: true};
    }

    if (q === "DELETE FROM hidden_posts WHERE slug = ?") {
      const existed = hiddenPosts.delete(params[0]);
      return {results: [], success: true, meta: {changes: existed ? 1 : 0}};
    }

    if (q.startsWith("INSERT INTO hidden_routes")) {
      const [path, reason, hidden_by, hidden_at] = params;
      hiddenRoutes.set(path, {path, reason, hidden_by, hidden_at});
      return {results: [], success: true, meta: {changes: 1}};
    }

    if (q === "SELECT path, reason, hidden_by, hidden_at FROM hidden_routes ORDER BY hidden_at DESC") {
      const results = [...hiddenRoutes.values()].sort((a, b) => b.hidden_at.localeCompare(a.hidden_at));
      return {results, success: true};
    }

    if (q === "SELECT path FROM hidden_routes") {
      const results = [...hiddenRoutes.values()].map(r => ({path: r.path}));
      return {results, success: true};
    }

    if (q === "SELECT path FROM hidden_routes WHERE path = ?") {
      const row = hiddenRoutes.get(params[0]);
      return {results: row ? [{path: row.path}] : [], success: true};
    }

    if (q === "DELETE FROM hidden_routes WHERE path = ?") {
      const existed = hiddenRoutes.delete(params[0]);
      return {results: [], success: true, meta: {changes: existed ? 1 : 0}};
    }

    if (q.startsWith("INSERT INTO contact_submissions")) {
      const [id, name, email, subject, message, ip_hash, user_agent, created_at, updated_at] = params;
      contactSubmissions.set(id, {
        id,
        name,
        email,
        subject,
        message,
        status: "new",
        notified_to: null,
        notification_error: null,
        ip_hash,
        user_agent,
        created_at,
        updated_at,
      });
      return {results: [], success: true, meta: {changes: 1}};
    }

    if (q === "SELECT * FROM contact_submissions WHERE status = ? ORDER BY created_at DESC LIMIT ?") {
      const [status, limit] = params;
      const results = [...contactSubmissions.values()]
        .filter(r => r.status === status)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, limit);
      return {results, success: true};
    }

    if (q === "SELECT * FROM contact_submissions ORDER BY created_at DESC LIMIT ?") {
      const [limit] = params;
      const results = [...contactSubmissions.values()]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, limit);
      return {results, success: true};
    }

    if (q === "SELECT * FROM contact_submissions WHERE id = ?") {
      const row = contactSubmissions.get(params[0]);
      return {results: row ? [row] : [], success: true};
    }

    if (q === "UPDATE contact_submissions SET status = ?, updated_at = ? WHERE id = ?") {
      const [status, updated_at, id] = params;
      const row = contactSubmissions.get(id);
      if (!row) return {results: [], success: true, meta: {changes: 0}};
      row.status = status;
      row.updated_at = updated_at;
      return {results: [], success: true, meta: {changes: 1}};
    }

    if (
      q ===
      "UPDATE contact_submissions SET notified_to = ?, notification_error = ?, updated_at = ? WHERE id = ?"
    ) {
      const [notified_to, notification_error, updated_at, id] = params;
      const row = contactSubmissions.get(id);
      if (!row) return {results: [], success: true, meta: {changes: 0}};
      row.notified_to = notified_to;
      row.notification_error = notification_error;
      row.updated_at = updated_at;
      return {results: [], success: true, meta: {changes: 1}};
    }

    if (q === "DELETE FROM contact_submissions WHERE id = ?") {
      const existed = contactSubmissions.delete(params[0]);
      return {results: [], success: true, meta: {changes: existed ? 1 : 0}};
    }

    if (q === "SELECT status, COUNT(*) AS cnt FROM contact_submissions GROUP BY status") {
      const buckets = new Map();
      for (const row of contactSubmissions.values()) {
        buckets.set(row.status, (buckets.get(row.status) ?? 0) + 1);
      }
      const results = [...buckets.entries()].map(([status, cnt]) => ({status, cnt}));
      return {results, success: true};
    }

    throw new Error(`Unexpected fake D1 query: ${q}`);
  }

  return {
    prepare(sql) {
      let bound = [];
      const stmt = {
        bind(...values) {
          bound = values;
          return stmt;
        },
        async first() {
          return exec(sql, bound).results[0] ?? null;
        },
        async all() {
          return exec(sql, bound);
        },
        async run() {
          return exec(sql, bound);
        },
      };
      return stmt;
    },
  };
}

function toBase64Url(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signJwt(privateKey, header, payload) {
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(payload));
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(`${h}.${p}`),
  );
  return `${h}.${p}.${toBase64Url(sig)}`;
}

function createFakeMessage({from, to, subject = "Hello!"}) {
  const rejected = [];
  const forwarded = [];
  return {
    from,
    to,
    headers: new Headers({subject}),
    setReject(reason) {
      rejected.push(reason);
    },
    async forward(rcptTo, headers) {
      forwarded.push({rcptTo, headers});
    },
    rejected,
    forwarded,
  };
}

test("alias and permission helpers normalize and validate safely", () => {
  assert.equal(normalizeAliasLocalPart("Admin@RiseAfterNest.com"), "admin");
  assert.equal(isValidAliasLocalPart("press-team"), true);
  assert.equal(isValidAliasLocalPart("bad alias!"), false);
  assert.deepEqual(
    parsePermissions(["email_roles", "invalid", "posts", "email_roles"]),
    ["email_roles", "posts"],
  );
});

test("Cloudflare Access JWT verification validates signature, issuer, aud, expiry, and cookie fallback", async () => {
  clearJwksCache();
  const pair = await crypto.subtle.generateKey(
    {name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256"},
    true,
    ["sign", "verify"],
  );
  const publicJwk = {...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "test-kid-1"};
  const mockFetch = async () =>
    new Response(JSON.stringify({keys: [publicJwk]}), {
      status: 200,
      headers: {"Content-Type": "application/json"},
    });

  const now = Math.floor(Date.now() / 1000);
  const validToken = await signJwt(
    pair.privateKey,
    {alg: "RS256", kid: "test-kid-1", typ: "JWT"},
    {
      iss: "https://rise.cloudflareaccess.com",
      aud: ["aud-tag-123"],
      email: "John.Doe@Gmail.com",
      exp: now + 300,
    },
  );

  const claims = await verifyAccessJwt(validToken, {
    teamDomain: "rise.cloudflareaccess.com",
    aud: "aud-tag-123",
    fetchImpl: mockFetch,
    nowSeconds: now,
  });
  assert.equal(claims?.email, "john.doe@gmail.com");

  const expiredToken = await signJwt(
    pair.privateKey,
    {alg: "RS256", kid: "test-kid-1"},
    {iss: "https://rise.cloudflareaccess.com", aud: "aud-tag-123", email: "john@example.com", exp: now - 10},
  );
  assert.equal(
    await verifyAccessJwt(expiredToken, {teamDomain: "rise.cloudflareaccess.com", aud: "aud-tag-123", fetchImpl: mockFetch, nowSeconds: now}),
    null,
  );

  const wrongAud = await signJwt(
    pair.privateKey,
    {alg: "RS256", kid: "test-kid-1"},
    {iss: "https://rise.cloudflareaccess.com", aud: "other-aud", email: "john@example.com", exp: now + 300},
  );
  assert.equal(
    await verifyAccessJwt(wrongAud, {teamDomain: "rise.cloudflareaccess.com", aud: "aud-tag-123", fetchImpl: mockFetch, nowSeconds: now}),
    null,
  );

  const wrongIss = await signJwt(
    pair.privateKey,
    {alg: "RS256", kid: "test-kid-1"},
    {iss: "https://evil.cloudflareaccess.com", aud: "aud-tag-123", email: "john@example.com", exp: now + 300},
  );
  assert.equal(
    await verifyAccessJwt(wrongIss, {teamDomain: "rise.cloudflareaccess.com", aud: "aud-tag-123", fetchImpl: mockFetch, nowSeconds: now}),
    null,
  );

  // Tampered signature
  const tampered = validToken.slice(0, -4) + "AAAA";
  assert.equal(
    await verifyAccessJwt(tampered, {teamDomain: "rise.cloudflareaccess.com", aud: "aud-tag-123", fetchImpl: mockFetch, nowSeconds: now}),
    null,
  );

  // Cookie fallback
  const reqWithCookie = new Request("https://riseafternest.com/admin/", {
    headers: {Cookie: `CF_Authorization=${encodeURIComponent(validToken)}`},
  });
  const idFromCookie = await authenticateRequest(
    reqWithCookie,
    {CF_ACCESS_TEAM_DOMAIN: "rise.cloudflareaccess.com", CF_ACCESS_AUD: "aud-tag-123"},
    {fetchImpl: mockFetch, nowSeconds: now},
  );
  assert.deepEqual(idFromCookie, {email: "john.doe@gmail.com", authMode: "cloudflare-access"});

  // Dev fallback only works on localhost without Access vars
  const devLocal = await authenticateRequest(
    new Request("http://localhost:4321/admin/"),
    {DEV_ADMIN_EMAIL: "Doug@Example.com"},
  );
  assert.deepEqual(devLocal, {email: "doug@example.com", authMode: "dev"});

  const devProdBlocked = await authenticateRequest(
    new Request("https://riseafternest.com/admin/"),
    {DEV_ADMIN_EMAIL: "doug@example.com"},
  );
  assert.equal(devProdBlocked, null);

  // Same-origin CSRF check
  assert.equal(
    verifySameOrigin(new Request("https://riseafternest.com/api/admin/roles", {method: "POST", headers: {Origin: "https://riseafternest.com"}})),
    true,
  );
  assert.equal(
    verifySameOrigin(new Request("https://riseafternest.com/api/admin/roles", {method: "POST", headers: {Origin: "https://evil.example"}})),
    false,
  );
});

test("unified roles enforce strict 1-to-1 alias uniqueness and union RBAC permissions", async () => {
  const db = createFakeD1();
  const adminRole = await createRole(db, {
    name: "Admin",
    aliasLocalPart: "admin@riseafternest.com",
    targetEmail: "john.doe@gmail.com",
    permissions: ["email_roles"],
  });
  const editorRole = await createRole(db, {
    name: "Editor",
    aliasLocalPart: "editor",
    targetEmail: "john.doe@gmail.com",
    permissions: ["posts"],
  });

  await assert.rejects(
    () => createRole(db, {name: "Duplicate", aliasLocalPart: "admin"}),
    /UNIQUE constraint failed: roles\.alias_local_part/,
  );

  const user = await resolveAdminUser({email: "JOHN.DOE@gmail.com", authMode: "cloudflare-access"}, db, {});
  assert.equal(user.isBootstrap, false);
  assert.deepEqual(user.permissions.sort(), ["email_roles", "posts"]);
  assert.equal(hasPermission(user, "email_roles"), true);
  assert.equal(hasPermission(user, "posts"), true);
  assert.equal(hasPermission(user, "media"), false);

  const unassigned = await resolveAdminUser({email: "stranger@gmail.com", authMode: "cloudflare-access"}, db, {});
  assert.deepEqual(unassigned.permissions, []);

  const bootstrap = await resolveAdminUser(
    {email: "owner@example.com", authMode: "cloudflare-access"},
    db,
    {ADMIN_BOOTSTRAP_EMAILS: "other@example.com, owner@example.com"},
  );
  assert.equal(bootstrap.isBootstrap, true);
  assert.deepEqual(bootstrap.permissions, [...ADMIN_PERMISSIONS]);

  // Changing targetEmail resets verification to pending
  await updateRoleVerification(db, adminRole.id, {
    cfDestinationId: "dest-1",
    verificationStatus: "verified",
    verificationError: null,
  });
  const changed = await updateRole(db, adminRole.id, {targetEmail: "new.admin@gmail.com"});
  assert.equal(changed.targetEmailChanged, true);
  assert.equal(changed.role.verificationStatus, "pending");
  assert.equal(changed.role.cfDestinationId, null);

  assert.equal(await deleteRole(db, editorRole.id), true);
  assert.equal(await getRoleById(db, editorRole.id), null);
  assert.equal((await listRoles(db)).length, 1);
});

test("inbound email router forwards verified roles, rejects others, and logs metadata only", async () => {
  const db = createFakeD1();
  const admin = await createRole(db, {
    name: "Admin",
    aliasLocalPart: "admin",
    targetEmail: "john.doe@gmail.com",
    permissions: ["email_roles"],
  });
  await updateRoleVerification(db, admin.id, {
    cfDestinationId: "dest-admin",
    verificationStatus: "verified",
    verificationError: null,
  });
  await createRole(db, {name: "Pending", aliasLocalPart: "press", targetEmail: "pending@gmail.com"});
  await createRole(db, {name: "Empty", aliasLocalPart: "empty", targetEmail: null});
  await createRole(db, {name: "Paused", aliasLocalPart: "paused", targetEmail: "paused@gmail.com", forwardingEnabled: false});

  const okMsg = createFakeMessage({from: "Reader@Example.com", to: "Admin@RiseAfterNest.com", subject: "Trip question"});
  const okDecision = await handleInboundEmail(okMsg, db, "riseafternest.com");
  assert.equal(okDecision.status, "forwarded");
  assert.equal(okMsg.forwarded.length, 1);
  assert.equal(okMsg.forwarded[0].rcptTo, "john.doe@gmail.com");
  assert.equal(okMsg.forwarded[0].headers.get("X-RiseAfterNest-Role"), "Admin");

  const unmappedMsg = createFakeMessage({from: "spam@example.com", to: "nobody@riseafternest.com", subject: "Spam"});
  assert.equal((await handleInboundEmail(unmappedMsg, db)).status, "rejected_unmapped");
  assert.equal(unmappedMsg.rejected.length, 1);

  const pendingMsg = createFakeMessage({from: "pr@example.com", to: "press@riseafternest.com", subject: "Collab"});
  assert.equal((await handleInboundEmail(pendingMsg, db)).status, "rejected_unverified");

  const emptyMsg = createFakeMessage({from: "hi@example.com", to: "empty@riseafternest.com", subject: "Hi"});
  assert.equal((await handleInboundEmail(emptyMsg, db)).status, "rejected_unassigned");

  const pausedMsg = createFakeMessage({from: "hi@example.com", to: "paused@riseafternest.com", subject: "Hi"});
  assert.equal((await handleInboundEmail(pausedMsg, db)).status, "rejected_disabled");

  const logs = await listEmailLogs(db, 10);
  assert.equal(logs.length, 5);
  assert.deepEqual(
    logs.map(l => l.status).sort(),
    ["forwarded", "rejected_disabled", "rejected_unassigned", "rejected_unmapped", "rejected_unverified"],
  );
  assert.ok(logs.every(l => !("body" in l)));
});

test("Cloudflare Email Routing API helper handles unconfigured and configured sync", async () => {
  const unconf = await ensureDestinationVerification({}, "john@gmail.com");
  assert.equal(unconf.status, "pending");
  assert.match(unconf.error ?? "", /not configured/i);

  const db = createFakeD1();
  await createRole(db, {name: "Admin", aliasLocalPart: "admin", targetEmail: "john@gmail.com"});
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({url: String(url), method: init.method ?? "GET"});
    if (init.method === "POST") {
      return new Response(JSON.stringify({success: true, result: {id: "cf-new-1", email: "alice@gmail.com", verified: null}}));
    }
    return new Response(
      JSON.stringify({
        success: true,
        result: [{id: "cf-john-1", email: "john@gmail.com", verified: "2026-12-20T00:00:00Z"}],
        result_info: {page: 1, total_pages: 1},
      }),
    );
  };

  const env = {CF_ACCOUNT_ID: "acct-123", CF_API_TOKEN: "tok-xyz"};
  const created = await ensureDestinationVerification(env, "alice@gmail.com", fakeFetch);
  assert.equal(created.status, "pending");
  assert.equal(created.cfDestinationId, "cf-new-1");
  assert.ok(calls.some(c => c.method === "POST"));

  const summary = await syncAllRolesVerification(env, db, fakeFetch);
  assert.deepEqual(summary, {checked: 1, verified: 1, pending: 0, missing: 0, configured: true});
  const [role] = await listRoles(db);
  assert.equal(role.verificationStatus, "verified");
  assert.equal(role.cfDestinationId, "cf-john-1");
});

test("post visibility hides and restores posts and strips hidden journal cards", async () => {
  const db = createFakeD1();
  assert.equal(extractBlogSlug("/blog/six-days-in-paradise2/"), "six-days-in-paradise2");
  assert.equal(extractBlogSlug("/blog/six-days-in-paradise2"), "six-days-in-paradise2");
  assert.equal(extractBlogSlug("/destinations/nassau/"), null);
  assert.equal(isJournalPath("/journal/"), true);
  assert.equal(isJournalPath("/journal"), true);
  assert.equal(isJournalPath("/about/"), false);

  await hidePost(db, {slug: "Six-Days-In-Paradise2", reason: "Updating photos", hiddenBy: "doug@example.com"});
  assert.equal(await isPostHidden(db, "six-days-in-paradise2"), true);
  assert.equal((await getHiddenPostSlugs(db)).has("six-days-in-paradise2"), true);
  assert.equal((await listHiddenPosts(db))[0].reason, "Updating photos");

  const sampleJournal = new Response(
    `<div class="story-grid">
      <article class="story-card" data-post-slug="six-days-in-paradise2"><h3>Hidden</h3></article>
      <article class="story-card" data-post-slug="visible-story"><h3>Visible</h3></article>
    </div>`,
    {status: 200, headers: {"Content-Type": "text/html; charset=utf-8"}},
  );
  const filtered = await filterHiddenJournalCards(sampleJournal, await getHiddenPostSlugs(db));
  const html = await filtered.text();
  assert.equal(filtered.headers.get("Cache-Control"), "no-store");
  assert.doesNotMatch(html, /six-days-in-paradise2/);
  assert.match(html, /visible-story/);

  assert.equal(await restorePost(db, "six-days-in-paradise2"), true);
  assert.equal(await isPostHidden(db, "six-days-in-paradise2"), false);
});

function streamFromText(text) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

test("inbound email relay prefixes subject, sets Reply-To, preserves attachments, and falls back safely", async () => {
  const db = createFakeD1();
  const admin = await createRole(db, {
    name: "Admin",
    aliasLocalPart: "admin",
    targetEmail: "mrtedweb@gmail.com",
    permissions: ["email_roles"],
  });
  await updateRoleVerification(db, admin.id, {
    cfDestinationId: "dest-admin",
    verificationStatus: "verified",
    verificationError: null,
  });

  const boundary = "ran-boundary-123";
  const rawMime = [
    'From: "Jane Traveler" <jane@example.com>',
    "To: admin@riseafternest.com",
    "Subject: Question about Nassau",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Hi Doug & Tara, loved your Nassau post!",
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "",
    "<html><body><p>Hi <strong>Doug &amp; Tara</strong>, loved your Nassau post!</p></body></html>",
    `--${boundary}`,
    'Content-Type: text/plain; name="note.txt"',
    'Content-Disposition: attachment; filename="note.txt"',
    "Content-Transfer-Encoding: base64",
    "",
    btoa("hello attachment"),
    `--${boundary}--`,
    "",
  ].join("\r\n");

  const sent = [];
  const fakeEmailSender = {
    async send(payload) {
      sent.push(payload);
      return {messageId: "msg-1"};
    },
  };

  const relayMsg = {
    ...createFakeMessage({from: "jane@example.com", to: "admin@riseafternest.com", subject: "Question about Nassau"}),
    raw: streamFromText(rawMime),
  };

  const decision = await handleInboundEmail(relayMsg, db, "riseafternest.com", fakeEmailSender);
  assert.equal(decision.status, "forwarded");
  assert.equal(decision.mode, "relay");
  assert.equal(sent.length, 1);
  assert.equal(relayMsg.forwarded.length, 0);

  const mail = sent[0];
  assert.equal(mail.to, "mrtedweb@gmail.com");
  assert.deepEqual(mail.from, {email: "admin@riseafternest.com", name: "Rise After Nest (Admin)"});
  assert.deepEqual(mail.replyTo, {email: "jane@example.com", name: "Jane Traveler"});
  assert.equal(mail.subject, "[Rise After Nest · Admin] Question about Nassau");
  assert.match(mail.text, /Original sender: Jane Traveler <jane@example\.com>/);
  assert.match(mail.text, /loved your Nassau post!/);
  assert.match(mail.html, /Rise After Nest/);
  assert.match(mail.html, /Jane Traveler &lt;jane@example\.com&gt;/);
  assert.match(mail.html, /<strong>Doug &amp; Tara<\/strong>/);
  assert.equal(mail.attachments?.length, 1);
  assert.equal(mail.attachments[0].filename, "note.txt");
  assert.equal(mail.attachments[0].type, "text/plain");
  assert.equal(mail.attachments[0].disposition, "attachment");

  // No double-prefixing and plain string replyTo when sender has no display name
  const replyMime = [
    "From: plain@example.com",
    "To: admin@riseafternest.com",
    "Subject: [Rise After Nest · Admin] Re: Question",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Follow up message",
  ].join("\r\n");
  const replyMsg = {
    ...createFakeMessage({from: "plain@example.com", to: "admin@riseafternest.com", subject: "[Rise After Nest · Admin] Re: Question"}),
    raw: streamFromText(replyMime),
  };
  await handleInboundEmail(replyMsg, db, "riseafternest.com", fakeEmailSender);
  assert.equal(sent[1].subject, "[Rise After Nest · Admin] Re: Question");
  assert.equal(sent[1].replyTo, "plain@example.com");

  // Falls back to message.forward() if EMAIL binding throws
  const failingSender = {
    async send() {
      throw new Error("Sending not ready");
    },
  };
  const fallbackMsg = {
    ...createFakeMessage({from: "jane@example.com", to: "admin@riseafternest.com", subject: "Fallback test"}),
    raw: streamFromText(replyMime),
  };
  const fallbackDecision = await handleInboundEmail(fallbackMsg, db, "riseafternest.com", failingSender);
  assert.equal(fallbackDecision.status, "forwarded");
  assert.equal(fallbackDecision.mode, "forward_fallback");
  assert.equal(fallbackMsg.forwarded.length, 1);
  assert.equal(fallbackMsg.forwarded[0].rcptTo, "mrtedweb@gmail.com");

  const logs = await listEmailLogs(db, 10);
  assert.equal(logs.length, 3);
  assert.ok(logs.every(l => l.status === "forwarded"));
  assert.ok(logs.some(l => l.subject === "[Rise After Nest · Admin] Question about Nassau"));
});

test("route visibility protects core paths, hides any route, and strips destination cards", async () => {
  const db = createFakeD1();
  assert.equal(normalizeRoutePath("/Destinations/Key-Largo"), "/destinations/key-largo/");
  assert.equal(normalizeRoutePath("/"), "/");
  assert.throws(() => normalizeRoutePath("/../secret"));
  assert.equal(isProtectedRoute("/"), true);
  assert.equal(isProtectedRoute("/admin/explorer/"), true);
  assert.equal(isProtectedRoute("/api/admin/roles"), true);
  assert.equal(isProtectedRoute("/destinations/key-largo/"), false);

  await assert.rejects(
    () => hideRoute(db, {path: "/", hiddenBy: "mrtedweb@gmail.com"}),
    /protected/,
  );

  await hideRoute(db, {path: "/destinations/key-largo", reason: "Rewriting tips", hiddenBy: "mrtedweb@gmail.com"});
  assert.equal(await isRouteHidden(db, "/destinations/key-largo/"), true);
  assert.equal((await listHiddenRoutes(db))[0].reason, "Rewriting tips");

  const destHtml = new Response(
    `<div class="destination-grid">
      <a class="destination-card" href="/destinations/nassau/" data-route-path="/destinations/nassau/"><h3>Nassau</h3></a>
      <a class="destination-card" href="/destinations/key-largo/" data-route-path="/destinations/key-largo/"><h3>Key Largo</h3></a>
    </div>`,
    {status: 200, headers: {"Content-Type": "text/html; charset=utf-8"}},
  );
  const filtered = await filterHiddenCardsFromHtml(destHtml, await getHiddenRoutePaths(db));
  const out = await filtered.text();
  assert.equal(filtered.headers.get("Cache-Control"), "no-store");
  assert.match(out, /Nassau/);
  assert.doesNotMatch(out, /Key Largo/);

  assert.equal(await restoreRoute(db, "/destinations/key-largo/"), true);
  assert.equal(await isRouteHidden(db, "/destinations/key-largo/"), false);
});

test("GitHub Markdown helper validates dates, round-trips UTF-8, saves, and deletes", async () => {
  const sample = "Sunset over Nassau — “magic” 🌅";
  assert.equal(decodeUtf8Base64(encodeUtf8Base64(sample)), sample);

  assert.equal(isValidIsoDateOrDatetime("2026-12-28"), true);
  assert.equal(isValidIsoDateOrDatetime("2026-12-28T12:00:00Z"), true);
  assert.equal(isValidIsoDateOrDatetime("2026-02-31"), false);
  assert.equal(isValidIsoDateOrDatetime("not-a-date"), false);

  const md = serializeMarkdownPost({
    title: 'Before the "First" Boat',
    excerpt: "Early morning at the harbor 🌅.",
    publishedAt: "2026-12-28",
    body: "## At the pier\n\nQuiet water.",
  });
  const parsed = parseMarkdownPost(md);
  assert.equal(parsed.title, 'Before the "First" Boat');
  assert.equal(parsed.excerpt, "Early morning at the harbor 🌅.");
  assert.equal(parsed.publishedAt, "2026-12-28");
  assert.match(parsed.body, /## At the pier/);

  assert.throws(
    () => serializeMarkdownPost({title: "Bad", excerpt: "Date", publishedAt: "2026-02-31", body: "Hello"}),
    /valid YYYY-MM-DD/,
  );

  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({url: String(url), method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null});
    if (init.method === "PUT") {
      return new Response(
        JSON.stringify({
          content: {sha: "new-sha-1", path: "astro-frontend/src/content/posts/hello-harbor.md"},
          commit: {sha: "commit-abc", html_url: "https://github.com/tedweb/rise-after-nest/commit/commit-abc"},
        }),
      );
    }
    if (init.method === "DELETE") {
      return new Response(
        JSON.stringify({commit: {sha: "commit-del", html_url: "https://github.com/tedweb/rise-after-nest/commit/commit-del"}}),
      );
    }
    return new Response("Not found", {status: 404});
  };

  const env = {GITHUB_TOKEN: "ghp_test", GITHUB_REPO: "tedweb/rise-after-nest", GITHUB_BRANCH: "main"};
  const saved = await saveGitHubMarkdownPost(
    env,
    {slug: "hello-harbor", title: "Hello Harbor", excerpt: "First note", publishedAt: "2026-12-28", body: "Hello world!"},
    fakeFetch,
  );
  assert.equal(saved.sha, "new-sha-1");
  assert.equal(saved.commitSha, "commit-abc");
  assert.equal(calls[0].method, "PUT");
  assert.match(calls[0].url, /astro-frontend\/src\/content\/posts\/hello-harbor\.md$/);

  const deleted = await deleteGitHubMarkdownPost(env, {slug: "hello-harbor", sha: "new-sha-1"}, fakeFetch);
  assert.equal(deleted.commitSha, "commit-del");
  assert.equal(calls[1].method, "DELETE");
  assert.equal(calls[1].body.sha, "new-sha-1");
});

test("buildSiteExplorerTree builds folders, flags deploying and hidden routes, and tracks orphans", () => {
  const {tree, stats} = buildSiteExplorerTree({
    posts: [
      {slug: "six-days-in-paradise2", title: "Six Days", excerpt: "Nassau", publishedAt: "2026-08-23T12:00:00Z", source: "sanity"},
      {slug: "dock-walk", title: "Dock Walk", excerpt: "Morning", publishedAt: "2026-12-20T00:00:00Z", source: "markdown"},
    ],
    githubSlugs: ["dock-walk", "upcoming-post"],
    hiddenRoutes: [
      {path: "/destinations/key-largo/", reason: "Updating", hiddenBy: "mrtedweb@gmail.com", hiddenAt: "2026-12-28T00:00:00Z"},
      {path: "/old-deleted-page/", reason: null, hiddenBy: "mrtedweb@gmail.com", hiddenAt: "2026-12-27T00:00:00Z"},
    ],
  });

  assert.equal(stats.astroCount, 8);
  assert.equal(stats.sanityCount, 1);
  assert.equal(stats.markdownCount, 2);
  assert.equal(stats.deployingCount, 1);
  assert.equal(stats.hiddenCount, 2);

  const blogFolder = tree.children.find(c => c.path === "/blog/");
  assert.ok(blogFolder);
  assert.equal(blogFolder.children.find(c => c.slug === "dock-walk")?.editable, true);
  assert.equal(blogFolder.children.find(c => c.slug === "six-days-in-paradise2")?.editable, false);
  assert.equal(blogFolder.children.find(c => c.slug === "upcoming-post")?.deploying, true);

  const destFolder = tree.children.find(c => c.path === "/destinations/");
  assert.equal(destFolder.children.find(c => c.path === "/destinations/key-largo/")?.hidden, true);
  assert.equal(tree.children.find(c => c.path === "/old-deleted-page/")?.source, "orphan");
});

test("verifyTurnstileToken validates success, action, hostname, length, and fails closed", async () => {
  const prodHosts = parseAllowedHostnames(" riseafternest.com , ");
  assert.deepEqual([...prodHosts], ["riseafternest.com"]);

  const okResult = await verifyTurnstileToken({
    token: "valid-token",
    secret: "secret-key",
    expectedAction: "contact",
    expectedHostnames: prodHosts,
    remoteIp: "203.0.113.10",
    fetchImpl: async () =>
      new Response(JSON.stringify({success: true, action: "contact", hostname: "riseafternest.com"}), {
        status: 200,
      }),
  });
  assert.equal(okResult.ok, true);
  assert.equal(okResult.hostname, "riseafternest.com");

  const wrongAction = await verifyTurnstileToken({
    token: "valid-token",
    secret: "secret-key",
    expectedAction: "contact",
    expectedHostnames: prodHosts,
    fetchImpl: async () =>
      new Response(JSON.stringify({success: true, action: "login", hostname: "riseafternest.com"}), {
        status: 200,
      }),
  });
  assert.equal(wrongAction.ok, false);
  assert.deepEqual(wrongAction.errorCodes, ["action-mismatch"]);

  const wrongHost = await verifyTurnstileToken({
    token: "valid-token",
    secret: "secret-key",
    expectedAction: "contact",
    expectedHostnames: prodHosts,
    fetchImpl: async () =>
      new Response(JSON.stringify({success: true, action: "contact", hostname: "localhost"}), {
        status: 200,
      }),
  });
  assert.equal(wrongHost.ok, false);
  assert.deepEqual(wrongHost.errorCodes, ["hostname-mismatch"]);

  let called = false;
  const emptyToken = await verifyTurnstileToken({
    token: "   ",
    secret: "secret-key",
    expectedAction: "contact",
    expectedHostnames: prodHosts,
    fetchImpl: async () => {
      called = true;
      return new Response("{}");
    },
  });
  assert.equal(emptyToken.ok, false);
  assert.equal(called, false);

  const oversized = await verifyTurnstileToken({
    token: "a".repeat(2049),
    secret: "secret-key",
    expectedAction: "contact",
    expectedHostnames: prodHosts,
    fetchImpl: async () => {
      called = true;
      return new Response("{}");
    },
  });
  assert.equal(oversized.ok, false);
  assert.equal(called, false);

  const httpFail = await verifyTurnstileToken({
    token: "valid-token",
    secret: "secret-key",
    expectedAction: "contact",
    expectedHostnames: prodHosts,
    fetchImpl: async () => new Response("error", {status: 500}),
  });
  assert.equal(httpFail.ok, false);
  assert.deepEqual(httpFail.errorCodes, ["siteverify-http-error"]);

  const networkFail = await verifyTurnstileToken({
    token: "valid-token",
    secret: "secret-key",
    expectedAction: "contact",
    expectedHostnames: prodHosts,
    fetchImpl: async () => {
      throw new Error("boom");
    },
  });
  assert.equal(networkFail.ok, false);
  assert.deepEqual(networkFail.errorCodes, ["siteverify-error"]);
});

test("contact-repo validates input and supports full inbox CRUD and counts", async () => {
  assert.throws(
    () => validateContactInput({name: "", email: "a@b.co", message: "Hi"}),
    /Name must be between 1 and 120 characters/,
  );
  assert.throws(
    () => validateContactInput({name: "Ada", email: "not-an-email", message: "Hi"}),
    /Email address is not valid/,
  );
  assert.throws(
    () => validateContactInput({name: "Ada", email: "ada@example.com", message: "   "}),
    /Message must be between 1 and 5000 characters/,
  );

  const db = createFakeD1();
  const created = await createContactSubmission(db, {
    name: "  Ada Lovelace ",
    email: "ADA@Example.com",
    subject: "Nassau tips",
    message: "Loved your harbor photos!",
    ipHash: "deadbeef01234567",
    userAgent: "TestAgent/1.0",
  });
  assert.equal(created.name, "Ada Lovelace");
  assert.equal(created.email, "ada@example.com");
  assert.equal(created.status, "new");

  await updateContactNotificationResult(db, created.id, {
    notifiedTo: "mrtedweb@gmail.com",
    notificationError: null,
  });

  const allBefore = await listContactSubmissions(db);
  assert.equal(allBefore.length, 1);
  assert.equal(allBefore[0].notifiedTo, "mrtedweb@gmail.com");

  const updated = await updateContactSubmissionStatus(db, created.id, "read");
  assert.equal(updated?.status, "read");
  assert.equal((await listContactSubmissions(db, {status: "new"})).length, 0);
  assert.equal((await listContactSubmissions(db, {status: "read"})).length, 1);

  const counts = await getContactSubmissionCounts(db);
  assert.deepEqual(counts, {total: 1, newCount: 0, readCount: 1, archivedCount: 0});

  assert.equal(await deleteContactSubmission(db, created.id), true);
  assert.equal(await deleteContactSubmission(db, created.id), false);
  assert.deepEqual(await getContactSubmissionCounts(db), {
    total: 0,
    newCount: 0,
    readCount: 0,
    archivedCount: 0,
  });
});
