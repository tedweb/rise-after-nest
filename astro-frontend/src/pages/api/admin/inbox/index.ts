import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {jsonResponse, mapDbError, requireDb, requirePermission} from "../../../../lib/api-utils.ts";
import {
  getContactSubmissionCounts,
  isContactStatus,
  listContactSubmissions,
} from "../../../../lib/contact-repo.ts";

export const prerender = false;

export const GET: APIRoute = async ({locals, url}) => {
  const denied = requirePermission(locals.adminUser, "inbox");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  const rawStatus = url.searchParams.get("status");
  if (rawStatus !== null && rawStatus !== "" && rawStatus !== "all" && !isContactStatus(rawStatus)) {
    return jsonResponse({error: "Invalid status filter. Use new, read, or archived."}, 400);
  }
  const status = rawStatus && isContactStatus(rawStatus) ? rawStatus : undefined;

  try {
    const [submissions, counts] = await Promise.all([
      listContactSubmissions(env.DB!, {status, limit: 150}),
      getContactSubmissionCounts(env.DB!),
    ]);
    return jsonResponse({submissions, counts});
  } catch (error) {
    return mapDbError(error);
  }
};
