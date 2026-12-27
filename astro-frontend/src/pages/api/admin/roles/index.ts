import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import type {AdminPermission} from "../../../../lib/admin-types.ts";
import {jsonResponse, mapDbError, readJsonBody, requireDb, requirePermission} from "../../../../lib/api-utils.ts";
import {ensureDestinationVerification, isEmailApiConfigured} from "../../../../lib/cloudflare-email-api.ts";
import {createRole, listRoles, updateRoleVerification} from "../../../../lib/roles-repo.ts";

export const prerender = false;

export const GET: APIRoute = async ({locals}) => {
  const denied = requirePermission(locals.adminUser, "email_roles");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  try {
    const roles = await listRoles(env.DB!);
    return jsonResponse({
      roles,
      emailDomain: env.EMAIL_DOMAIN?.trim() || "riseafternest.com",
      emailApiConfigured: isEmailApiConfigured(env),
    });
  } catch (error) {
    return mapDbError(error);
  }
};

export const POST: APIRoute = async ({locals, request}) => {
  const denied = requirePermission(locals.adminUser, "email_roles");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  const body = await readJsonBody<{
    name?: unknown;
    aliasLocalPart?: unknown;
    targetEmail?: unknown;
    forwardingEnabled?: unknown;
    permissions?: unknown;
  }>(request);
  if (!body) return jsonResponse({error: "Invalid JSON body."}, 400);

  if (typeof body.name !== "string" || typeof body.aliasLocalPart !== "string") {
    return jsonResponse({error: "Role name and email alias are required."}, 400);
  }

  try {
    const emailDomain = env.EMAIL_DOMAIN?.trim() || "riseafternest.com";
    let role = await createRole(env.DB!, {
      name: body.name,
      aliasLocalPart: body.aliasLocalPart,
      targetEmail: typeof body.targetEmail === "string" ? body.targetEmail : null,
      forwardingEnabled: typeof body.forwardingEnabled === "boolean" ? body.forwardingEnabled : true,
      permissions: Array.isArray(body.permissions) ? (body.permissions as AdminPermission[]) : [],
      emailDomain,
    });

    let verificationMessage: string | null = null;
    if (role.targetEmail) {
      const verification = await ensureDestinationVerification(env, role.targetEmail);
      const updated = await updateRoleVerification(env.DB!, role.id, {
        cfDestinationId: verification.cfDestinationId,
        verificationStatus: verification.status,
        verificationError: verification.error,
      });
      if (updated) role = updated;
      verificationMessage = verification.error;
    }

    return jsonResponse({role, verificationMessage}, 201);
  } catch (error) {
    return mapDbError(error);
  }
};
