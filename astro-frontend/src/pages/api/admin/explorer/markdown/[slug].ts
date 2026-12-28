import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {jsonResponse, readJsonBody, requirePermission} from "../../../../../lib/api-utils.ts";
import {
  deleteGitHubMarkdownPost,
  getGitHubMarkdownPost,
  isGitHubConfigured,
  saveGitHubMarkdownPost,
} from "../../../../../lib/github-content-api.ts";
import {isValidPostSlug} from "../../../../../lib/post-visibility.ts";
import {restoreRoute} from "../../../../../lib/route-visibility.ts";

export const prerender = false;

function requireSlugAndGitHub(slugParam: string | undefined): {slug?: string; error?: Response} {
  if (!isGitHubConfigured(env)) {
    return {
      error: jsonResponse(
        {error: "GitHub integration is not configured. Set GITHUB_TOKEN as a Worker secret to edit or delete Markdown posts."},
        503,
      ),
    };
  }
  const slug = slugParam?.trim().toLowerCase() ?? "";
  if (!isValidPostSlug(slug)) {
    return {error: jsonResponse({error: "Invalid post slug."}, 400)};
  }
  return {slug};
}

export const GET: APIRoute = async ({locals, params}) => {
  const denied = requirePermission(locals.adminUser, "posts");
  if (denied) return denied;
  const check = requireSlugAndGitHub(params.slug);
  if (check.error) return check.error;

  try {
    const post = await getGitHubMarkdownPost(env, check.slug!);
    return jsonResponse({post});
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load Markdown post.";
    const status = /not found/i.test(message) ? 404 : 502;
    return jsonResponse({error: message}, status);
  }
};

export const PUT: APIRoute = async ({locals, params, request}) => {
  const denied = requirePermission(locals.adminUser, "posts");
  if (denied) return denied;
  const check = requireSlugAndGitHub(params.slug);
  if (check.error) return check.error;

  const body = await readJsonBody<{
    title?: unknown;
    excerpt?: unknown;
    publishedAt?: unknown;
    body?: unknown;
    sha?: unknown;
    commitMessage?: unknown;
  }>(request);

  if (
    !body ||
    typeof body.title !== "string" ||
    typeof body.excerpt !== "string" ||
    typeof body.publishedAt !== "string" ||
    typeof body.body !== "string"
  ) {
    return jsonResponse(
      {error: "title, excerpt, publishedAt, and body are all required strings."},
      400,
    );
  }

  try {
    let sha = typeof body.sha === "string" && body.sha.trim() ? body.sha.trim() : undefined;
    if (!sha) {
      const existing = await getGitHubMarkdownPost(env, check.slug!);
      sha = existing.sha;
    }

    const result = await saveGitHubMarkdownPost(env, {
      slug: check.slug!,
      title: body.title,
      excerpt: body.excerpt,
      publishedAt: body.publishedAt,
      body: body.body,
      sha,
      commitMessage: typeof body.commitMessage === "string" ? body.commitMessage : undefined,
    });

    return jsonResponse({
      slug: result.slug,
      path: `/blog/${result.slug}/`,
      repoPath: result.path,
      sha: result.sha,
      commitSha: result.commitSha,
      commitUrl: result.commitUrl,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to update Markdown post.";
    const status = /Title must|Excerpt must|Published date|Post body|Invalid/i.test(message)
      ? 400
      : /not found/i.test(message)
        ? 404
        : 502;
    return jsonResponse({error: message}, status);
  }
};

export const DELETE: APIRoute = async ({locals, params, request}) => {
  const denied = requirePermission(locals.adminUser, "posts");
  if (denied) return denied;
  const check = requireSlugAndGitHub(params.slug);
  if (check.error) return check.error;

  const body = await readJsonBody<{sha?: unknown; commitMessage?: unknown}>(request);

  try {
    const result = await deleteGitHubMarkdownPost(env, {
      slug: check.slug!,
      sha: body && typeof body.sha === "string" ? body.sha : undefined,
      commitMessage:
        body && typeof body.commitMessage === "string" ? body.commitMessage : undefined,
    });

    if (env.DB) {
      await restoreRoute(env.DB, `/blog/${check.slug!}/`).catch(() => false);
    }

    return jsonResponse({
      deleted: true,
      slug: result.slug,
      path: `/blog/${result.slug}/`,
      repoPath: result.path,
      commitSha: result.commitSha,
      commitUrl: result.commitUrl,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to delete Markdown post.";
    const status = /not found/i.test(message) ? 404 : 502;
    return jsonResponse({error: message}, status);
  }
};
