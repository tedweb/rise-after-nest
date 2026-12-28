import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {jsonResponse, mapDbError, requireDb, requirePermission} from "../../../../lib/api-utils.ts";
import {getGitHubConfig, listGitHubMarkdownFiles} from "../../../../lib/github-content-api.ts";
import {loadAllJournalPostsFresh} from "../../../../lib/journal.ts";
import {listHiddenRoutes} from "../../../../lib/route-visibility.ts";
import {buildSiteExplorerTree} from "../../../../lib/site-map.ts";

export const prerender = false;

export const GET: APIRoute = async ({locals}) => {
  const denied = requirePermission(locals.adminUser, "posts");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  try {
    const github = getGitHubConfig(env);
    const [posts, hiddenRoutes, githubFiles] = await Promise.all([
      loadAllJournalPostsFresh(),
      listHiddenRoutes(env.DB!),
      github.configured
        ? listGitHubMarkdownFiles(env).catch(err => {
            console.warn("Unable to list GitHub Markdown files:", err);
            return [];
          })
        : Promise.resolve([]),
    ]);

    const {tree, stats} = buildSiteExplorerTree({
      posts: posts.map(post => ({
        slug: post.slug,
        title: post.title,
        excerpt: post.excerpt,
        publishedAt: post.publishedAt,
        source: post.source ?? "sanity",
      })),
      githubSlugs: githubFiles.map(file => file.slug),
      hiddenRoutes,
    });

    return jsonResponse({
      tree,
      stats,
      githubConfigured: github.configured,
      githubRepo: github.repo,
      githubBranch: github.branch,
      sanityProjectId: import.meta.env.PUBLIC_SANITY_PROJECT_ID || "fmwd9w5x",
      sanityStudioUrl: env.SANITY_STUDIO_URL?.trim() || null,
    });
  } catch (error) {
    return mapDbError(error);
  }
};
