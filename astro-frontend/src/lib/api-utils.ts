import type {AdminPermission, AdminUser, WorkerEnv} from "./admin-types.ts";
import {hasPermission} from "./auth.ts";

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}

export function requirePermission(
  user: AdminUser | undefined,
  permission: AdminPermission,
): Response | null {
  if (!user) {
    return jsonResponse({error: "Authentication required."}, 401);
  }
  if (!hasPermission(user, permission)) {
    return jsonResponse({error: `Missing required permission: ${permission}.`}, 403);
  }
  return null;
}

export function requireDb(env: WorkerEnv): Response | null {
  if (!env.DB) {
    return jsonResponse(
      {error: "D1 database binding (DB) is not configured. See ADMIN_SETUP.md."},
      503,
    );
  }
  return null;
}

export async function readJsonBody<T = Record<string, unknown>>(request: Request): Promise<T | null> {
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

export function mapDbError(error: unknown): Response {
  const message = error instanceof Error ? error.message : "Database error.";
  if (/UNIQUE constraint failed/i.test(message)) {
    if (/alias_local_part/i.test(message)) {
      return jsonResponse({error: "That email alias is already assigned to another role."}, 409);
    }
    if (/roles\.name/i.test(message)) {
      return jsonResponse({error: "A role with that name already exists."}, 409);
    }
    return jsonResponse({error: "A record with that unique value already exists."}, 409);
  }
  if (
    /must be between|is not valid|must use lowercase|Invalid post slug|not found/i.test(message)
  ) {
    const status = /not found/i.test(message) ? 404 : 400;
    return jsonResponse({error: message}, status);
  }
  console.error("Admin API error:", error);
  return jsonResponse({error: "Internal server error."}, 500);
}
