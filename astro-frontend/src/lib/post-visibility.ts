import type {D1DatabaseLike, HiddenPostRecord} from "./admin-types.ts";
import {
  filterHiddenCardsFromHtml,
  hideRoute,
  isRouteHidden,
  listHiddenRoutes,
  restoreRoute,
} from "./route-visibility.ts";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function normalizeSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

export function isValidPostSlug(slug: string): boolean {
  return SLUG_RE.test(normalizeSlug(slug));
}

function toBlogPath(slug: string): string {
  return `/blog/${normalizeSlug(slug)}/`;
}

function extractSlugFromBlogPath(path: string): string | null {
  const match = path.match(/^\/blog\/([^/]+)\/$/i);
  return match?.[1] ? match[1].toLowerCase() : null;
}

export async function listHiddenPosts(db: D1DatabaseLike): Promise<HiddenPostRecord[]> {
  const routes = await listHiddenRoutes(db);
  const posts: HiddenPostRecord[] = [];
  for (const route of routes) {
    const slug = extractSlugFromBlogPath(route.path);
    if (slug) {
      posts.push({
        slug,
        reason: route.reason,
        hiddenBy: route.hiddenBy,
        hiddenAt: route.hiddenAt,
      });
    }
  }
  return posts;
}

export async function getHiddenPostSlugs(db: D1DatabaseLike): Promise<Set<string>> {
  const posts = await listHiddenPosts(db);
  return new Set(posts.map(p => p.slug));
}

export async function isPostHidden(db: D1DatabaseLike, slug: string): Promise<boolean> {
  return isRouteHidden(db, toBlogPath(slug));
}

export async function hidePost(
  db: D1DatabaseLike,
  input: {slug: string; reason?: string | null; hiddenBy: string},
): Promise<HiddenPostRecord> {
  const slug = normalizeSlug(input.slug);
  if (!isValidPostSlug(slug)) {
    throw new Error("Invalid post slug.");
  }
  const record = await hideRoute(db, {
    path: toBlogPath(slug),
    reason: input.reason,
    hiddenBy: input.hiddenBy,
  });
  return {
    slug,
    reason: record.reason,
    hiddenBy: record.hiddenBy,
    hiddenAt: record.hiddenAt,
  };
}

export async function restorePost(db: D1DatabaseLike, slug: string): Promise<boolean> {
  return restoreRoute(db, toBlogPath(slug));
}

export function extractBlogSlug(pathname: string): string | null {
  const match = pathname.match(/^\/blog\/([^/]+)\/?$/i);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]).toLowerCase();
  } catch {
    return null;
  }
}

export function isJournalPath(pathname: string): boolean {
  return pathname === "/journal" || pathname === "/journal/";
}

export async function filterHiddenJournalCards(
  response: Response,
  hiddenSlugs: Set<string>,
): Promise<Response> {
  const hiddenPaths = new Set([...hiddenSlugs].map(slug => toBlogPath(slug)));
  return filterHiddenCardsFromHtml(response, hiddenPaths);
}
