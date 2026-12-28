import type {HiddenRouteRecord, SiteNode} from "./admin-types.ts";
import {MARKDOWN_POSTS_DIR} from "./github-content-api.ts";
import {isProtectedRoute, normalizeRoutePath} from "./route-visibility.ts";

export interface StaticRouteDefinition {
  path: string;
  title: string;
  sourceRef: string;
  protected?: boolean;
}

export const STATIC_SITE_ROUTES: StaticRouteDefinition[] = [
  {path: "/", title: "Home", sourceRef: "astro-frontend/src/pages/index.astro", protected: true},
  {path: "/about/", title: "About Doug & Tara", sourceRef: "astro-frontend/src/pages/about.astro"},
  {path: "/follow-along/", title: "Follow Along", sourceRef: "astro-frontend/src/pages/follow-along.astro"},
  {path: "/rise-reviews/", title: "Rise Reviews", sourceRef: "astro-frontend/src/pages/rise-reviews/index.astro"},
  {path: "/destinations/", title: "Destinations", sourceRef: "astro-frontend/src/pages/destinations/index.astro"},
  {path: "/destinations/nassau/", title: "Nassau, The Bahamas", sourceRef: "astro-frontend/src/pages/destinations/nassau.astro"},
  {path: "/destinations/key-largo/", title: "Key Largo, Florida", sourceRef: "astro-frontend/src/pages/destinations/key-largo.astro"},
  {path: "/journal/", title: "Travel Journal", sourceRef: "astro-frontend/src/pages/journal/index.astro"},
];

export interface ExplorerPostSummary {
  slug: string;
  title: string;
  excerpt: string;
  publishedAt: string;
  source: "sanity" | "markdown";
}

export interface SiteExplorerStats {
  totalPages: number;
  hiddenCount: number;
  astroCount: number;
  sanityCount: number;
  markdownCount: number;
  deployingCount: number;
}

function segmentName(path: string): string {
  if (path === "/") return "/";
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function ensureFolderNode(parent: SiteNode, folderPath: string, title: string): SiteNode {
  parent.children ??= [];
  let folder = parent.children.find(child => child.kind === "folder" && child.path === folderPath);
  if (!folder) {
    folder = {
      path: folderPath,
      name: segmentName(folderPath),
      title,
      kind: "folder",
      source: "folder",
      hidden: false,
      editable: false,
      deletable: false,
      children: [],
    };
    parent.children.push(folder);
  }
  return folder;
}

export function buildSiteExplorerTree(input: {
  posts: ExplorerPostSummary[];
  githubSlugs?: string[];
  hiddenRoutes: HiddenRouteRecord[];
}): {tree: SiteNode; stats: SiteExplorerStats} {
  const hiddenMap = new Map<string, HiddenRouteRecord>();
  for (const record of input.hiddenRoutes) {
    hiddenMap.set(normalizeRoutePath(record.path), record);
  }

  const root: SiteNode = {
    path: "/",
    name: "riseafternest.com",
    title: "riseafternest.com",
    kind: "folder",
    source: "folder",
    hidden: false,
    protected: true,
    editable: false,
    deletable: false,
    children: [],
  };

  const seenPaths = new Set<string>();
  const stats: SiteExplorerStats = {
    totalPages: 0,
    hiddenCount: 0,
    astroCount: 0,
    sanityCount: 0,
    markdownCount: 0,
    deployingCount: 0,
  };

  const addLeaf = (targetParent: SiteNode, node: SiteNode) => {
    targetParent.children ??= [];
    targetParent.children.push(node);
    seenPaths.add(node.path);
    stats.totalPages += 1;
    if (node.hidden) stats.hiddenCount += 1;
    if (node.source === "astro") stats.astroCount += 1;
    if (node.source === "sanity") stats.sanityCount += 1;
    if (node.source === "markdown") stats.markdownCount += 1;
    if (node.deploying) stats.deployingCount += 1;
  };

  const destinationsFolder = ensureFolderNode(root, "/destinations/", "Destinations");
  const blogFolder = ensureFolderNode(root, "/blog/", "Travel Journal Posts");

  for (const route of STATIC_SITE_ROUTES) {
    const path = normalizeRoutePath(route.path);
    const hidden = hiddenMap.get(path);
    const node: SiteNode = {
      path,
      name: path === "/" ? "/ (Home)" : segmentName(path),
      title: route.title,
      kind: "page",
      source: "astro",
      sourceRef: route.sourceRef,
      hidden: Boolean(hidden),
      hiddenReason: hidden?.reason ?? null,
      hiddenBy: hidden?.hiddenBy ?? null,
      hiddenAt: hidden?.hiddenAt ?? null,
      protected: Boolean(route.protected || isProtectedRoute(path)),
      editable: false,
      deletable: false,
    };

    if (path.startsWith("/destinations/") && path !== "/destinations/") {
      addLeaf(destinationsFolder, node);
    } else if (path === "/destinations/") {
      addLeaf(destinationsFolder, {...node, name: "index (Destinations)"});
    } else {
      addLeaf(root, node);
    }
  }

  const githubSet = new Set((input.githubSlugs ?? []).map(s => s.toLowerCase()));
  const postSlugs = new Set<string>();

  const sortedPosts = [...input.posts].sort(
    (a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt),
  );

  for (const post of sortedPosts) {
    const slug = post.slug.toLowerCase();
    postSlugs.add(slug);
    const path = `/blog/${slug}/`;
    const hidden = hiddenMap.get(path);
    const isMarkdown = post.source === "markdown";
    addLeaf(blogFolder, {
      path,
      name: slug,
      title: post.title,
      kind: "page",
      source: post.source,
      sourceRef: isMarkdown ? `${MARKDOWN_POSTS_DIR}/${slug}.md` : `Sanity post · ${slug}`,
      excerpt: post.excerpt,
      publishedAt: post.publishedAt,
      slug,
      hidden: Boolean(hidden),
      hiddenReason: hidden?.reason ?? null,
      hiddenBy: hidden?.hiddenBy ?? null,
      hiddenAt: hidden?.hiddenAt ?? null,
      protected: false,
      editable: isMarkdown,
      deletable: isMarkdown,
      deploying: false,
    });
  }

  // Freshly committed Markdown files in GitHub awaiting Cloudflare rebuild
  for (const rawSlug of githubSet) {
    if (postSlugs.has(rawSlug)) continue;
    const path = `/blog/${rawSlug}/`;
    const hidden = hiddenMap.get(path);
    addLeaf(blogFolder, {
      path,
      name: rawSlug,
      title: rawSlug,
      kind: "page",
      source: "markdown",
      sourceRef: `${MARKDOWN_POSTS_DIR}/${rawSlug}.md`,
      excerpt: "Committed to GitHub — waiting for Cloudflare rebuild to go live.",
      slug: rawSlug,
      hidden: Boolean(hidden),
      hiddenReason: hidden?.reason ?? null,
      hiddenBy: hidden?.hiddenBy ?? null,
      hiddenAt: hidden?.hiddenAt ?? null,
      protected: false,
      editable: true,
      deletable: true,
      deploying: true,
    });
  }

  // Orphaned hidden routes whose source page is no longer in the build
  for (const [path, hidden] of hiddenMap.entries()) {
    if (seenPaths.has(path)) continue;
    const targetFolder = path.startsWith("/blog/")
      ? blogFolder
      : path.startsWith("/destinations/")
        ? destinationsFolder
        : root;
    const blogMatch = path.match(/^\/blog\/([^/]+)\/$/);
    addLeaf(targetFolder, {
      path,
      name: segmentName(path),
      title: blogMatch?.[1] ?? path,
      kind: "page",
      source: "orphan",
      sourceRef: "No longer present in current build",
      slug: blogMatch?.[1],
      hidden: true,
      hiddenReason: hidden.reason,
      hiddenBy: hidden.hiddenBy,
      hiddenAt: hidden.hiddenAt,
      protected: false,
      editable: false,
      deletable: false,
    });
  }

  // Keep root cleanly ordered: home + pages first, then folders
  root.children = (root.children ?? []).sort((a, b) => {
    if (a.path === "/") return -1;
    if (b.path === "/") return 1;
    if (a.kind !== b.kind) return a.kind === "page" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {tree: root, stats};
}
