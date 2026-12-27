import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {jsonResponse, mapDbError, requireDb, requirePermission} from "../../../../lib/api-utils.ts";
import {syncAllRolesVerification} from "../../../../lib/cloudflare-email-api.ts";
import {listRoles} from "../../../../lib/roles-repo.ts";

export const prerender = false;

export const POST: APIRoute = async ({locals}) => {
  const denied = requirePermission(locals.adminUser, "email_roles");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  try {
    const summary = await syncAllRolesVerification(env, env.DB!);
    const roles = await listRoles(env.DB!);
    return jsonResponse({summary, roles});
  } catch (error) {
    return mapDbError(error);
  }
};
