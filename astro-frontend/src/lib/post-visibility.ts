import type {D1DatabaseLike, HiddenPostRecord} from "./admin-types.ts";

interface HiddenPostRow {
  slug: string;
  reason: string | null;
  hidden_by: string;
  hidden_at: string;
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function normalizeSlug(slug: string): string {
  return slug.trim().toLowerCase();
}

export function isValidPostSlug(slug: string): boolean {
  return SLUG_RE.test(normalizeSlug(slug));
}

function mapHiddenRow(row: HiddenPostRow): HiddenPostRecord {
  return {
    slug: row.slug,
    reason: row.reason,
    hiddenBy: row.hidden_by,
    hiddenAt: row.hidden_at,
  };
}

export async function listHiddenPosts(db: D1DatabaseLike): Promise<HiddenPostRecord[]> {
  const {results} = await db
    .prepare("SELECT slug, reason, hidden_by, hidden_at FROM hidden_posts ORDER BY hidden_at DESC")
    .all<HiddenPostRow>();
  return results.map(mapHiddenRow);
}

export async function getHiddenPostSlugs(db: D1DatabaseLike): Promise<Set<string>> {
  const {results} = await db
    .prepare("SELECT slug FROM hidden_posts")
    .all<{slug: string}>();
  return new Set(results.map(row => normalizeSlug(row.slug)));
}

export async function isPostHidden(db: D1DatabaseLike, slug: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT slug FROM hidden_posts WHERE slug = ?")
    .bind(normalizeSlug(slug))
    .first<{slug: string}>();
  return Boolean(row);
}

export async function hidePost(
  db: D1DatabaseLike,
  input: {slug: string; reason?: string | null; hiddenBy: string},
): Promise<HiddenPostRecord> {
  const slug = normalizeSlug(input.slug);
  if (!isValidPostSlug(slug)) {
    throw new Error("Invalid post slug.");
  }
  const reason = input.reason?.trim() ? input.reason.trim().slice(0, 240) : null;
  const hiddenBy = input.hiddenBy.trim().toLowerCase();
  const hiddenAt = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO hidden_posts (slug, reason, hidden_by, hidden_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         reason = excluded.reason,
         hidden_by = excluded.hidden_by,
         hidden_at = excluded.hidden_at`,
    )
    .bind(slug, reason, hiddenBy, hiddenAt)
    .run();

  return {slug, reason, hiddenBy, hiddenAt};
}

export async function restorePost(db: D1DatabaseLike, slug: string): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM hidden_posts WHERE slug = ?")
    .bind(normalizeSlug(slug))
    .run();
  return (result.meta?.changes ?? 0) > 0;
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripHiddenArticlesFromHtml(html: string, hiddenSlugs: Set<string>): string {
  let output = html;
  for (const slug of hiddenSlugs) {
    const escaped = escapeRegExp(slug);
    const re = new RegExp(
      `<article\\b[^>]*data-post-slug=["']${escaped}["'][^>]*>[\\s\\S]*?<\\/article>`,
      "gi",
    );
    output = output.replace(re, "");
  }
  return output;
}

export async function filterHiddenJournalCards(
  response: Response,
  hiddenSlugs: Set<string>,
): Promise<Response> {
  if (hiddenSlugs.size === 0 || !response.ok) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) return response;

  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");

  if (typeof HTMLRewriter !== "undefined") {
    const rewriter = new HTMLRewriter().on("article[data-post-slug]", {
      element(element) {
        const slug = element.getAttribute("data-post-slug")?.toLowerCase();
        if (slug && hiddenSlugs.has(slug)) {
          element.remove();
        }
      },
    });
    const transformed = rewriter.transform(response);
    return new Response(transformed.body, {
      status: transformed.status,
      statusText: transformed.statusText,
      headers,
    });
  }

  const html = await response.text();
  return new Response(stripHiddenArticlesFromHtml(html, hiddenSlugs), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
