import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import {jsonResponse, mapDbError, requireDb, requirePermission} from "../../../../lib/api-utils.ts";
import {loadAllJournalPostsFresh} from "../../../../lib/journal.ts";
import {listHiddenPosts} from "../../../../lib/post-visibility.ts";

export const prerender = false;

export const GET: APIRoute = async ({locals}) => {
  const denied = requirePermission(locals.adminUser, "posts");
  if (denied) return denied;
  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  try {
    const [posts, hiddenList] = await Promise.all([
      loadAllJournalPostsFresh(),
      listHiddenPosts(env.DB!),
    ]);
    const hiddenMap = new Map(hiddenList.map(item => [item.slug, item]));
    const items = posts.map(post => {
      const hidden = hiddenMap.get(post.slug.toLowerCase());
      hiddenMap.delete(post.slug.toLowerCase());
      return {
        slug: post.slug,
        title: post.title,
        excerpt: post.excerpt,
        publishedAt: post.publishedAt,
        source: post.source ?? "sanity",
        hidden: Boolean(hidden),
        hiddenReason: hidden?.reason ?? null,
        hiddenBy: hidden?.hiddenBy ?? null,
        hiddenAt: hidden?.hiddenAt ?? null,
        orphaned: false,
      };
    });

    for (const orphan of hiddenMap.values()) {
      items.push({
        slug: orphan.slug,
        title: orphan.slug,
        excerpt: "No longer present in Sanity or Markdown sources.",
        publishedAt: orphan.hiddenAt,
        source: "sanity",
        hidden: true,
        hiddenReason: orphan.reason,
        hiddenBy: orphan.hiddenBy,
        hiddenAt: orphan.hiddenAt,
        orphaned: true,
      });
    }

    return jsonResponse({posts: items});
  } catch (error) {
    return mapDbError(error);
  }
};
