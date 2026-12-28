import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {jsonResponse, readJsonBody, requirePermission} from "../../../../../lib/api-utils.ts";
import {
  isGitHubConfigured,
  listGitHubMarkdownFiles,
  saveGitHubMarkdownPost,
} from "../../../../../lib/github-content-api.ts";
import {loadAllJournalPostsFresh} from "../../../../../lib/journal.ts";
import {isValidPostSlug} from "../../../../../lib/post-visibility.ts";

export const prerender = false;

export const POST: APIRoute = async ({locals, request}) => {
  const denied = requirePermission(locals.adminUser, "posts");
  if (denied) return denied;
  if (!isGitHubConfigured(env)) {
    return jsonResponse(
      {error: "GitHub integration is not configured. Set GITHUB_TOKEN as a Worker secret to create Markdown posts."},
      503,
    );
  }

  const body = await readJsonBody<{
    slug?: unknown;
    title?: unknown;
    excerpt?: unknown;
    publishedAt?: unknown;
    body?: unknown;
    commitMessage?: unknown;
  }>(request);

  if (
    !body ||
    typeof body.slug !== "string" ||
    typeof body.title !== "string" ||
    typeof body.excerpt !== "string" ||
    typeof body.publishedAt !== "string" ||
    typeof body.body !== "string"
  ) {
    return jsonResponse(
      {error: "slug, title, excerpt, publishedAt, and body are all required strings."},
      400,
    );
  }

  const slug = body.slug.trim().toLowerCase();
  if (!isValidPostSlug(slug)) {
    return jsonResponse(
      {error: "Invalid slug. Use lowercase letters, numbers, and single hyphens."},
      400,
    );
  }

  try {
    const [existingPosts, githubFiles] = await Promise.all([
      loadAllJournalPostsFresh(),
      listGitHubMarkdownFiles(env),
    ]);
    const existingSlugs = new Set([
      ...existingPosts.map(p => p.slug.toLowerCase()),
      ...githubFiles.map(f => f.slug.toLowerCase()),
    ]);
    if (existingSlugs.has(slug)) {
      return jsonResponse({error: `A story with slug "${slug}" already exists.`}, 409);
    }

    const result = await saveGitHubMarkdownPost(env, {
      slug,
      title: body.title,
      excerpt: body.excerpt,
      publishedAt: body.publishedAt,
      body: body.body,
      commitMessage: typeof body.commitMessage === "string" ? body.commitMessage : undefined,
    });

    return jsonResponse(
      {
        slug: result.slug,
        path: `/blog/${result.slug}/`,
        repoPath: result.path,
        sha: result.sha,
        commitSha: result.commitSha,
        commitUrl: result.commitUrl,
      },
      201,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to create Markdown post.";
    const status = /Title must|Excerpt must|Published date|Post body|Invalid slug/i.test(message)
      ? 400
      : /already exists/i.test(message)
        ? 409
        : 502;
    return jsonResponse({error: message}, status);
  }
};
