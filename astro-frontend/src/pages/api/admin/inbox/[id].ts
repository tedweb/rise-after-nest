import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {
  jsonResponse,
  mapDbError,
  readJsonBody,
  requireDb,
  requirePermission,
} from "../../../../lib/api-utils.ts";
import {
  deleteContactSubmission,
  getContactSubmissionCounts,
  isContactStatus,
  updateContactSubmissionStatus,
} from "../../../../lib/contact-repo.ts";

export const prerender = false;

export const PATCH: APIRoute = async ({locals, params, request}) => {
  const denied = requirePermission(locals.adminUser, "inbox");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  const id = params.id?.trim();
  if (!id) return jsonResponse({error: "Submission ID is required."}, 400);

  const body = await readJsonBody<{status?: unknown}>(request);
  if (!body || !isContactStatus(body.status)) {
    return jsonResponse({error: "Status must be one of: new, read, archived."}, 400);
  }

  try {
    const submission = await updateContactSubmissionStatus(env.DB!, id, body.status);
    if (!submission) return jsonResponse({error: "Submission not found."}, 404);
    const counts = await getContactSubmissionCounts(env.DB!);
    return jsonResponse({submission, counts});
  } catch (error) {
    return mapDbError(error);
  }
};

export const DELETE: APIRoute = async ({locals, params}) => {
  const denied = requirePermission(locals.adminUser, "inbox");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  const id = params.id?.trim();
  if (!id) return jsonResponse({error: "Submission ID is required."}, 400);

  try {
    const deleted = await deleteContactSubmission(env.DB!, id);
    if (!deleted) return jsonResponse({error: "Submission not found."}, 404);
    const counts = await getContactSubmissionCounts(env.DB!);
    return jsonResponse({deleted: true, id, counts});
  } catch (error) {
    return mapDbError(error);
  }
};
