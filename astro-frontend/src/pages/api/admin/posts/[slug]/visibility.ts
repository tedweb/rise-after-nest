import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {jsonResponse, mapDbError, readJsonBody, requireDb, requirePermission} from "../../../../../lib/api-utils.ts";
import {hidePost, isValidPostSlug, restorePost} from "../../../../../lib/post-visibility.ts";

export const prerender = false;

export const POST: APIRoute = async ({locals, params, request}) => {
  const denied = requirePermission(locals.adminUser, "posts");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  const slug = params.slug?.trim().toLowerCase() ?? "";
  if (!isValidPostSlug(slug)) {
    return jsonResponse({error: "Invalid post slug."}, 400);
  }

  const body = await readJsonBody<{hidden?: unknown; reason?: unknown}>(request);
  if (!body || typeof body.hidden !== "boolean") {
    return jsonResponse({error: "Request body must include boolean field 'hidden'."}, 400);
  }

  try {
    if (body.hidden) {
      const record = await hidePost(env.DB!, {
        slug,
        reason: typeof body.reason === "string" ? body.reason : null,
        hiddenBy: locals.adminUser!.email,
      });
      return jsonResponse({slug, hidden: true, record});
    }
    const restored = await restorePost(env.DB!, slug);
    return jsonResponse({slug, hidden: false, restored});
  } catch (error) {
    return mapDbError(error);
  }
};
