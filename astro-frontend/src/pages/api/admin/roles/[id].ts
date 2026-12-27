import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import type {AdminPermission} from "../../../../lib/admin-types.ts";
import {jsonResponse, mapDbError, readJsonBody, requireDb, requirePermission} from "../../../../lib/api-utils.ts";
import {ensureDestinationVerification} from "../../../../lib/cloudflare-email-api.ts";
import {deleteRole, updateRole, updateRoleVerification} from "../../../../lib/roles-repo.ts";

export const prerender = false;

export const PATCH: APIRoute = async ({locals, params, request}) => {
  const denied = requirePermission(locals.adminUser, "email_roles");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  const id = params.id?.trim();
  if (!id) return jsonResponse({error: "Role ID is required."}, 400);

  const body = await readJsonBody<{
    name?: unknown;
    aliasLocalPart?: unknown;
    targetEmail?: unknown;
    forwardingEnabled?: unknown;
    permissions?: unknown;
  }>(request);
  if (!body) return jsonResponse({error: "Invalid JSON body."}, 400);

  try {
    const emailDomain = env.EMAIL_DOMAIN?.trim() || "riseafternest.com";
    const result = await updateRole(env.DB!, id, {
      name: typeof body.name === "string" ? body.name : undefined,
      aliasLocalPart: typeof body.aliasLocalPart === "string" ? body.aliasLocalPart : undefined,
      targetEmail:
        body.targetEmail === null
          ? null
          : typeof body.targetEmail === "string"
            ? body.targetEmail
            : undefined,
      forwardingEnabled:
        typeof body.forwardingEnabled === "boolean" ? body.forwardingEnabled : undefined,
      permissions: Array.isArray(body.permissions) ? (body.permissions as AdminPermission[]) : undefined,
      emailDomain,
    });

    let role = result.role;
    let verificationMessage: string | null = null;
    if (result.targetEmailChanged && role.targetEmail) {
      const verification = await ensureDestinationVerification(env, role.targetEmail);
      const updated = await updateRoleVerification(env.DB!, role.id, {
        cfDestinationId: verification.cfDestinationId,
        verificationStatus: verification.status,
        verificationError: verification.error,
      });
      if (updated) role = updated;
      verificationMessage = verification.error;
    }

    return jsonResponse({role, verificationMessage});
  } catch (error) {
    return mapDbError(error);
  }
};

export const DELETE: APIRoute = async ({locals, params}) => {
  const denied = requirePermission(locals.adminUser, "email_roles");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  const id = params.id?.trim();
  if (!id) return jsonResponse({error: "Role ID is required."}, 400);

  try {
    const deleted = await deleteRole(env.DB!, id);
    if (!deleted) return jsonResponse({error: "Role not found."}, 404);
    return jsonResponse({deleted: true, id});
  } catch (error) {
    return mapDbError(error);
  }
};
