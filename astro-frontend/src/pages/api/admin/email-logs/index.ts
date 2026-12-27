import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {jsonResponse, mapDbError, requireDb, requirePermission} from "../../../../lib/api-utils.ts";
import {listEmailLogs} from "../../../../lib/roles-repo.ts";

export const prerender = false;

export const GET: APIRoute = async ({locals, url}) => {
  const denied = requirePermission(locals.adminUser, "email_roles");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  const limitParam = Number(url.searchParams.get("limit") ?? "50");
  try {
    const logs = await listEmailLogs(env.DB!, Number.isFinite(limitParam) ? limitParam : 50);
    return jsonResponse({logs});
  } catch (error) {
    return mapDbError(error);
  }
};
