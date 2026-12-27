import {
  normalizeEmail,
  type D1DatabaseLike,
  type VerificationStatus,
  type WorkerEnv,
} from "./admin-types.ts";
import {listRoles, updateRoleVerification} from "./roles-repo.ts";

interface CloudflareDestinationAddress {
  id: string;
  email: string;
  verified?: string | null;
}

interface CloudflareApiEnvelope<T> {
  success: boolean;
  result?: T;
  errors?: Array<{code?: number; message?: string}>;
  result_info?: {
    page?: number;
    total_pages?: number;
  };
}

export interface DestinationVerificationResult {
  status: VerificationStatus;
  cfDestinationId: string | null;
  error: string | null;
}

export function isEmailApiConfigured(env: WorkerEnv): boolean {
  return Boolean(env.CF_ACCOUNT_ID?.trim() && env.CF_API_TOKEN?.trim());
}

function apiBase(env: WorkerEnv): string {
  const accountId = env.CF_ACCOUNT_ID!.trim();
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/email/routing/addresses`;
}

function authHeaders(env: WorkerEnv): HeadersInit {
  return {
    Authorization: `Bearer ${env.CF_API_TOKEN!.trim()}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

function formatApiError(body: CloudflareApiEnvelope<unknown> | null, status: number): string {
  const message = body?.errors?.[0]?.message;
  return message ? `Cloudflare API: ${message}` : `Cloudflare API request failed (${status}).`;
}

export async function listAllDestinationAddresses(
  env: WorkerEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<CloudflareDestinationAddress[]> {
  const collected: CloudflareDestinationAddress[] = [];
  let page = 1;
  const maxPages = 10;

  while (page <= maxPages) {
    const response = await fetchImpl(`${apiBase(env)}?per_page=100&page=${page}`, {
      headers: authHeaders(env),
    });
    const body = (await response.json()) as CloudflareApiEnvelope<CloudflareDestinationAddress[]>;
    if (!response.ok || !body.success || !Array.isArray(body.result)) {
      throw new Error(formatApiError(body, response.status));
    }
    collected.push(...body.result);
    const totalPages = body.result_info?.total_pages ?? 1;
    if (page >= totalPages) break;
    page += 1;
  }

  return collected;
}

async function createDestinationAddress(
  env: WorkerEnv,
  email: string,
  fetchImpl: typeof fetch,
): Promise<CloudflareDestinationAddress> {
  const response = await fetchImpl(apiBase(env), {
    method: "POST",
    headers: authHeaders(env),
    body: JSON.stringify({email}),
  });
  const body = (await response.json()) as CloudflareApiEnvelope<CloudflareDestinationAddress>;
  if (!response.ok || !body.success || !body.result) {
    throw new Error(formatApiError(body, response.status));
  }
  return body.result;
}

async function deleteDestinationAddress(
  env: WorkerEnv,
  id: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const response = await fetchImpl(`${apiBase(env)}/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: authHeaders(env),
  });
  if (!response.ok && response.status !== 404) {
    const body = (await response.json().catch(() => null)) as CloudflareApiEnvelope<unknown> | null;
    throw new Error(formatApiError(body, response.status));
  }
}

export async function ensureDestinationVerification(
  env: WorkerEnv,
  email: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DestinationVerificationResult> {
  if (!isEmailApiConfigured(env)) {
    return {
      status: "pending",
      cfDestinationId: null,
      error: "Cloudflare Email Routing API credentials not configured yet (CF_ACCOUNT_ID / CF_API_TOKEN).",
    };
  }
  const normalized = normalizeEmail(email);
  try {
    const existing = await listAllDestinationAddresses(env, fetchImpl);
    const match = existing.find(item => normalizeEmail(item.email) === normalized);
    if (match) {
      return {
        status: match.verified ? "verified" : "pending",
        cfDestinationId: match.id,
        error: null,
      };
    }
    const created = await createDestinationAddress(env, normalized, fetchImpl);
    return {
      status: created.verified ? "verified" : "pending",
      cfDestinationId: created.id,
      error: null,
    };
  } catch (error) {
    return {
      status: "error",
      cfDestinationId: null,
      error: error instanceof Error ? error.message : "Failed to verify destination address.",
    };
  }
}

export async function resendDestinationVerification(
  env: WorkerEnv,
  email: string,
  existingId?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<DestinationVerificationResult> {
  if (!isEmailApiConfigured(env)) {
    return {
      status: "pending",
      cfDestinationId: existingId ?? null,
      error: "Cloudflare Email Routing API credentials not configured yet (CF_ACCOUNT_ID / CF_API_TOKEN).",
    };
  }
  const normalized = normalizeEmail(email);
  try {
    const all = await listAllDestinationAddresses(env, fetchImpl);
    const match =
      all.find(item => normalizeEmail(item.email) === normalized) ??
      (existingId ? all.find(item => item.id === existingId) : undefined);

    if (match?.verified) {
      return {status: "verified", cfDestinationId: match.id, error: null};
    }
    if (match) {
      await deleteDestinationAddress(env, match.id, fetchImpl);
    }
    const created = await createDestinationAddress(env, normalized, fetchImpl);
    return {
      status: created.verified ? "verified" : "pending",
      cfDestinationId: created.id,
      error: null,
    };
  } catch (error) {
    return {
      status: "error",
      cfDestinationId: existingId ?? null,
      error: error instanceof Error ? error.message : "Failed to resend verification email.",
    };
  }
}

export async function syncAllRolesVerification(
  env: WorkerEnv,
  db: D1DatabaseLike,
  fetchImpl: typeof fetch = fetch,
): Promise<{checked: number; verified: number; pending: number; missing: number; configured: boolean}> {
  if (!isEmailApiConfigured(env)) {
    return {checked: 0, verified: 0, pending: 0, missing: 0, configured: false};
  }
  const roles = await listRoles(db);
  const addresses = await listAllDestinationAddresses(env, fetchImpl);
  const byEmail = new Map(addresses.map(addr => [normalizeEmail(addr.email), addr]));
  const now = new Date().toISOString();

  let checked = 0;
  let verified = 0;
  let pending = 0;
  let missing = 0;

  for (const role of roles) {
    if (!role.targetEmail) continue;
    checked += 1;
    const match = byEmail.get(normalizeEmail(role.targetEmail));
    if (!match) {
      missing += 1;
      await updateRoleVerification(db, role.id, {
        cfDestinationId: null,
        verificationStatus: "pending",
        verificationError: "Destination address not found in Cloudflare Email Routing yet.",
        checkedAt: now,
      });
    } else if (match.verified) {
      verified += 1;
      await updateRoleVerification(db, role.id, {
        cfDestinationId: match.id,
        verificationStatus: "verified",
        verificationError: null,
        checkedAt: now,
      });
    } else {
      pending += 1;
      await updateRoleVerification(db, role.id, {
        cfDestinationId: match.id,
        verificationStatus: "pending",
        verificationError: null,
        checkedAt: now,
      });
    }
  }

  return {checked, verified, pending, missing, configured: true};
}
