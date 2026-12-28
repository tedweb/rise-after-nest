import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {jsonResponse, mapDbError, readJsonBody, requireDb, requirePermission} from "../../../../lib/api-utils.ts";
import {
  hideRoute,
  isProtectedRoute,
  normalizeRoutePath,
  restoreRoute,
} from "../../../../lib/route-visibility.ts";

export const prerender = false;

export const POST: APIRoute = async ({locals, request}) => {
  const denied = requirePermission(locals.adminUser, "posts");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  const body = await readJsonBody<{path?: unknown; hidden?: unknown; reason?: unknown}>(request);
  if (!body || typeof body.path !== "string" || typeof body.hidden !== "boolean") {
    return jsonResponse({error: "Request body must include string 'path' and boolean 'hidden'."}, 400);
  }

  let normalizedPath: string;
  try {
    normalizedPath = normalizeRoutePath(body.path);
  } catch {
    return jsonResponse({error: "Invalid route path."}, 400);
  }

  if (body.hidden && isProtectedRoute(normalizedPath)) {
    return jsonResponse({error: `Route "${normalizedPath}" is protected and cannot be hidden.`}, 400);
  }

  try {
    if (body.hidden) {
      const record = await hideRoute(env.DB!, {
        path: normalizedPath,
        reason: typeof body.reason === "string" ? body.reason : null,
        hiddenBy: locals.adminUser!.email,
      });
      return jsonResponse({path: normalizedPath, hidden: true, record});
    }
    const restored = await restoreRoute(env.DB!, normalizedPath);
    return jsonResponse({path: normalizedPath, hidden: false, restored});
  } catch (error) {
    return mapDbError(error);
  }
};
