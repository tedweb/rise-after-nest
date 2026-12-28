import type {D1DatabaseLike, HiddenRouteRecord} from "./admin-types.ts";

interface HiddenRouteRow {
  path: string;
  reason: string | null;
  hidden_by: string;
  hidden_at: string;
}

export function normalizeRoutePath(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error("Invalid route path.");
  let pathname = raw;
  try {
    if (/^https?:\/\//i.test(raw)) {
      pathname = new URL(raw).pathname;
    } else {
      pathname = raw.split("?")[0]?.split("#")[0] ?? raw;
    }
  } catch {
    throw new Error("Invalid route path.");
  }
  if (!pathname.startsWith("/")) {
    pathname = `/${pathname}`;
  }
  if (pathname.includes("..") || pathname.includes("\\")) {
    throw new Error("Invalid route path.");
  }
  pathname = pathname.replace(/\/{2,}/g, "/").toLowerCase();
  if (pathname === "/") return "/";
  if (!pathname.endsWith("/")) {
    pathname = `${pathname}/`;
  }
  if (!/^\/[a-z0-9._/-]+\/$/.test(pathname)) {
    throw new Error("Invalid route path.");
  }
  return pathname;
}

export function isProtectedRoute(input: string): boolean {
  let path: string;
  try {
    path = normalizeRoutePath(input);
  } catch {
    return true;
  }
  return (
    path === "/" ||
    path === "/404/" ||
    path === "/404.html/" ||
    path === "/admin/" ||
    path.startsWith("/admin/") ||
    path === "/api/" ||
    path.startsWith("/api/")
  );
}

function mapHiddenRouteRow(row: HiddenRouteRow): HiddenRouteRecord {
  return {
    path: row.path,
    reason: row.reason,
    hiddenBy: row.hidden_by,
    hiddenAt: row.hidden_at,
  };
}

export async function listHiddenRoutes(db: D1DatabaseLike): Promise<HiddenRouteRecord[]> {
  const {results} = await db
    .prepare("SELECT path, reason, hidden_by, hidden_at FROM hidden_routes ORDER BY hidden_at DESC")
    .all<HiddenRouteRow>();
  return results.map(mapHiddenRouteRow);
}

export async function getHiddenRoutePaths(db: D1DatabaseLike): Promise<Set<string>> {
  const {results} = await db
    .prepare("SELECT path FROM hidden_routes")
    .all<{path: string}>();
  return new Set(results.map(row => normalizeRoutePath(row.path)));
}

export async function isRouteHidden(db: D1DatabaseLike, pathname: string): Promise<boolean> {
  let normalized: string;
  try {
    normalized = normalizeRoutePath(pathname);
  } catch {
    return false;
  }
  if (isProtectedRoute(normalized)) return false;
  const row = await db
    .prepare("SELECT path FROM hidden_routes WHERE path = ?")
    .bind(normalized)
    .first<{path: string}>();
  return Boolean(row);
}

export async function hideRoute(
  db: D1DatabaseLike,
  input: {path: string; reason?: string | null; hiddenBy: string},
): Promise<HiddenRouteRecord> {
  const path = normalizeRoutePath(input.path);
  if (isProtectedRoute(path)) {
    throw new Error(`Route "${path}" is protected and cannot be hidden.`);
  }
  const reason = input.reason?.trim() ? input.reason.trim().slice(0, 240) : null;
  const hiddenBy = input.hiddenBy.trim().toLowerCase();
  const hiddenAt = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO hidden_routes (path, reason, hidden_by, hidden_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         reason = excluded.reason,
         hidden_by = excluded.hidden_by,
         hidden_at = excluded.hidden_at`,
    )
    .bind(path, reason, hiddenBy, hiddenAt)
    .run();

  return {path, reason, hiddenBy, hiddenAt};
}

export async function restoreRoute(db: D1DatabaseLike, inputPath: string): Promise<boolean> {
  const path = normalizeRoutePath(inputPath);
  const result = await db
    .prepare("DELETE FROM hidden_routes WHERE path = ?")
    .bind(path)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripHiddenCardsFallback(html: string, hiddenPaths: Set<string>): string {
  let output = html;
  for (const rawPath of hiddenPaths) {
    const escapedPath = escapeRegExp(rawPath);
    const reRoute = new RegExp(
      `<(article|a)\\b[^>]*data-route-path=["']${escapedPath}["'][^>]*>[\\s\\S]*?<\\/\\1>`,
      "gi",
    );
    output = output.replace(reRoute, "");

    const blogMatch = rawPath.match(/^\/blog\/([^/]+)\/$/);
    if (blogMatch?.[1]) {
      const escapedSlug = escapeRegExp(blogMatch[1]);
      const reSlug = new RegExp(
        `<article\\b[^>]*data-post-slug=["']${escapedSlug}["'][^>]*>[\\s\\S]*?<\\/article>`,
        "gi",
      );
      output = output.replace(reSlug, "");
    }
  }
  return output;
}

export async function filterHiddenCardsFromHtml(
  response: Response,
  hiddenPaths: Set<string>,
): Promise<Response> {
  if (hiddenPaths.size === 0 || !response.ok) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) return response;

  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");

  if (typeof HTMLRewriter !== "undefined") {
    const rewriter = new HTMLRewriter()
      .on("[data-route-path]", {
        element(element) {
          const raw = element.getAttribute("data-route-path");
          if (!raw) return;
          try {
            if (hiddenPaths.has(normalizeRoutePath(raw))) {
              element.remove();
            }
          } catch {
            // Ignore malformed attribute values.
          }
        },
      })
      .on("article[data-post-slug]", {
        element(element) {
          const slug = element.getAttribute("data-post-slug")?.trim().toLowerCase();
          if (slug && hiddenPaths.has(`/blog/${slug}/`)) {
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
  return new Response(stripHiddenCardsFallback(html, hiddenPaths), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
