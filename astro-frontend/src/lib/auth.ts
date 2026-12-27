import {
  ADMIN_PERMISSIONS,
  normalizeEmail,
  parseBootstrapEmails,
  parsePermissions,
  type AdminIdentity,
  type AdminPermission,
  type AdminUser,
  type D1DatabaseLike,
  type WorkerEnv,
} from "./admin-types.ts";

type JwkWithKid = JsonWebKey & {kid?: string; alg?: string; use?: string};

type JwksCacheEntry = {
  keys: JwkWithKid[];
  expiresAt: number;
};

const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;
const jwksCache = new Map<string, JwksCacheEntry>();

export function clearJwksCache(): void {
  jwksCache.clear();
}

function normalizeTeamDomain(teamDomain: string): string {
  return teamDomain.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
}

function decodeBase64Url(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJsonSegment<T>(input: string): T | null {
  try {
    const text = new TextDecoder().decode(decodeBase64Url(input));
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function fetchJwksKeys(
  teamDomain: string,
  fetchImpl: typeof fetch,
  forceRefresh = false,
): Promise<JwkWithKid[]> {
  const cached = jwksCache.get(teamDomain);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.keys;
  }
  const url = `https://${teamDomain}/cdn-cgi/access/certs`;
  const response = await fetchImpl(url, {headers: {Accept: "application/json"}});
  if (!response.ok) {
    throw new Error(`Failed to fetch Cloudflare Access certs (${response.status})`);
  }
  const body = (await response.json()) as {keys?: JwkWithKid[]};
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache.set(teamDomain, {keys, expiresAt: Date.now() + JWKS_CACHE_TTL_MS});
  return keys;
}

export interface VerifyAccessJwtOptions {
  teamDomain: string;
  aud: string;
  fetchImpl?: typeof fetch;
  nowSeconds?: number;
}

export interface VerifiedAccessClaims {
  email: string;
  sub?: string;
  iss: string;
  aud: string | string[];
  exp: number;
}

export async function verifyAccessJwt(
  token: string,
  options: VerifyAccessJwtOptions,
): Promise<VerifiedAccessClaims | null> {
  const parts = token.trim().split(".");
  if (parts.length !== 3) return null;
  const [headerSeg, payloadSeg, signatureSeg] = parts;
  if (!headerSeg || !payloadSeg || !signatureSeg) return null;

  const header = decodeJsonSegment<{alg?: string; kid?: string}>(headerSeg);
  if (!header || header.alg !== "RS256") return null;

  const payload = decodeJsonSegment<Record<string, unknown>>(payloadSeg);
  if (!payload) return null;

  const teamDomain = normalizeTeamDomain(options.teamDomain);
  const expectedIssuer = `https://${teamDomain}`;
  const iss = typeof payload.iss === "string" ? payload.iss.replace(/\/+$/, "").toLowerCase() : "";
  if (iss !== expectedIssuer) return null;

  const audClaim = payload.aud;
  const audMatches =
    typeof audClaim === "string"
      ? audClaim === options.aud
      : Array.isArray(audClaim) && audClaim.includes(options.aud);
  if (!audMatches) return null;

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = typeof payload.exp === "number" ? payload.exp : 0;
  if (exp <= now) return null;

  if (typeof payload.nbf === "number" && payload.nbf > now + 60) {
    return null;
  }

  const email = typeof payload.email === "string" ? normalizeEmail(payload.email) : "";
  if (!email) return null;

  const fetchImpl = options.fetchImpl ?? fetch;
  let keys: JwkWithKid[];
  try {
    keys = await fetchJwksKeys(teamDomain, fetchImpl, false);
  } catch {
    return null;
  }

  const pickKey = (list: JwkWithKid[]): JwkWithKid[] => {
    if (header.kid) {
      const exact = list.filter(k => k.kid === header.kid);
      return exact;
    }
    return list;
  };

  let candidates = pickKey(keys);
  if (candidates.length === 0 && header.kid) {
    try {
      keys = await fetchJwksKeys(teamDomain, fetchImpl, true);
      candidates = pickKey(keys);
    } catch {
      return null;
    }
  }
  if (candidates.length === 0) return null;

  const signedBytes = new TextEncoder().encode(`${headerSeg}.${payloadSeg}`);
  const signatureBytes = decodeBase64Url(signatureSeg);

  for (const jwk of candidates) {
    try {
      const cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        {name: "RSASSA-PKCS1-v1_5", hash: "SHA-256"},
        false,
        ["verify"],
      );
      const valid = await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        cryptoKey,
        signatureBytes,
        signedBytes,
      );
      if (valid) {
        return {
          email,
          sub: typeof payload.sub === "string" ? payload.sub : undefined,
          iss,
          aud: audClaim as string | string[],
          exp,
        };
      }
    } catch {
      // Try next candidate key if import/verify fails for a mismatched JWK.
    }
  }
  return null;
}

function readCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export async function authenticateRequest(
  request: Request,
  env: WorkerEnv,
  options?: {fetchImpl?: typeof fetch; nowSeconds?: number},
): Promise<AdminIdentity | null> {
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const aud = env.CF_ACCESS_AUD?.trim();

  if (teamDomain && aud) {
    const token =
      request.headers.get("Cf-Access-Jwt-Assertion") ??
      readCookie(request.headers.get("cookie"), "CF_Authorization");
    if (!token) return null;
    const claims = await verifyAccessJwt(token, {
      teamDomain,
      aud,
      fetchImpl: options?.fetchImpl,
      nowSeconds: options?.nowSeconds,
    });
    if (!claims) return null;
    return {email: claims.email, authMode: "cloudflare-access"};
  }

  const devEmail = env.DEV_ADMIN_EMAIL?.trim();
  if (devEmail) {
    try {
      const hostname = new URL(request.url).hostname.toLowerCase();
      if (hostname === "localhost" || hostname === "127.0.0.1") {
        return {email: normalizeEmail(devEmail), authMode: "dev"};
      }
    } catch {
      return null;
    }
  }

  return null;
}

interface RoleAuthRow {
  id: string;
  name: string;
  alias_local_part: string;
  permissions_json: string;
}

export async function resolveAdminUser(
  identity: AdminIdentity,
  db: D1DatabaseLike | undefined,
  env: WorkerEnv,
): Promise<AdminUser> {
  const email = normalizeEmail(identity.email);
  const isBootstrap = parseBootstrapEmails(env.ADMIN_BOOTSTRAP_EMAILS).has(email);

  let matchedRoles: AdminUser["roles"] = [];
  if (db) {
    const {results} = await db
      .prepare(
        "SELECT id, name, alias_local_part, permissions_json FROM roles WHERE LOWER(target_email) = ? ORDER BY name ASC",
      )
      .bind(email)
      .all<RoleAuthRow>();
    matchedRoles = results.map(row => ({
      id: row.id,
      name: row.name,
      aliasLocalPart: row.alias_local_part,
      permissions: parsePermissions(row.permissions_json),
    }));
  }

  let permissions: AdminPermission[];
  if (isBootstrap) {
    permissions = [...ADMIN_PERMISSIONS];
  } else {
    const union = new Set<AdminPermission>();
    for (const role of matchedRoles) {
      for (const perm of role.permissions) {
        union.add(perm);
      }
    }
    permissions = [...union];
  }

  return {
    ...identity,
    email,
    isBootstrap,
    roles: matchedRoles,
    permissions,
  };
}

export function hasPermission(user: AdminUser | undefined, permission: AdminPermission): boolean {
  if (!user) return false;
  return user.isBootstrap || user.permissions.includes(permission);
}

export function verifySameOrigin(request: Request): boolean {
  const expectedOrigin = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  if (origin) {
    return origin === expectedOrigin;
  }
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin;
    } catch {
      return false;
    }
  }
  return false;
}
