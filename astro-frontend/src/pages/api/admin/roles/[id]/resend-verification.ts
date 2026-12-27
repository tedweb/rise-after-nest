import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {jsonResponse, mapDbError, requireDb, requirePermission} from "../../../../../lib/api-utils.ts";
import {resendDestinationVerification} from "../../../../../lib/cloudflare-email-api.ts";
import {getRoleById, updateRoleVerification} from "../../../../../lib/roles-repo.ts";

export const prerender = false;

export const POST: APIRoute = async ({locals, params}) => {
  const denied = requirePermission(locals.adminUser, "email_roles");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  const id = params.id?.trim();
  if (!id) return jsonResponse({error: "Role ID is required."}, 400);

  try {
    const role = await getRoleById(env.DB!, id);
    if (!role) return jsonResponse({error: "Role not found."}, 404);
    if (!role.targetEmail) {
      return jsonResponse({error: "Assign a target email address before sending verification."}, 400);
    }

    const verification = await resendDestinationVerification(
      env,
      role.targetEmail,
      role.cfDestinationId,
    );
    const updated = await updateRoleVerification(env.DB!, role.id, {
      cfDestinationId: verification.cfDestinationId,
      verificationStatus: verification.status,
      verificationError: verification.error,
    });
    return jsonResponse({role: updated ?? role, verificationMessage: verification.error});
  } catch (error) {
    return mapDbError(error);
  }
};
