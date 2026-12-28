import type {WorkerEnv} from "./admin-types.ts";
import {isValidPostSlug} from "./post-visibility.ts";

export const MARKDOWN_POSTS_DIR = "astro-frontend/src/content/posts";
const DEFAULT_GITHUB_REPO = "tedweb/rise-after-nest";
const DEFAULT_GITHUB_BRANCH = "main";

export interface GitHubMarkdownSummary {
  slug: string;
  name: string;
  path: string;
  sha: string;
}

export interface MarkdownPostPayload {
  title: string;
  excerpt: string;
  publishedAt: string;
  body: string;
}

export interface GitHubMarkdownPost extends MarkdownPostPayload {
  slug: string;
  sha: string;
  path: string;
}

export interface GitHubSaveResult {
  slug: string;
  path: string;
  sha: string;
  commitSha: string;
  commitUrl: string | null;
}

export function getGitHubConfig(env: WorkerEnv): {
  token: string;
  repo: string;
  branch: string;
  configured: boolean;
} {
  const token = env.GITHUB_TOKEN?.trim() ?? "";
  const repo = env.GITHUB_REPO?.trim() || DEFAULT_GITHUB_REPO;
  const branch = env.GITHUB_BRANCH?.trim() || DEFAULT_GITHUB_BRANCH;
  return {token, repo, branch, configured: Boolean(token && repo)};
}

export function isGitHubConfigured(env: WorkerEnv): boolean {
  return getGitHubConfig(env).configured;
}

export function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function decodeUtf8Base64(base64: string): string {
  const clean = base64.replace(/\s+/g, "");
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function isValidIsoDateOrDatetime(value: string): boolean {
  const trimmed = value.trim();
  const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const dt = new Date(Date.UTC(year, month - 1, day));
    return (
      dt.getUTCFullYear() === year &&
      dt.getUTCMonth() === month - 1 &&
      dt.getUTCDate() === day
    );
  }
  const dateTime = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/,
  );
  if (dateTime) {
    const year = Number(dateTime[1]);
    const month = Number(dateTime[2]);
    const day = Number(dateTime[3]);
    const dt = new Date(Date.UTC(year, month - 1, day));
    const calendarValid =
      dt.getUTCFullYear() === year &&
      dt.getUTCMonth() === month - 1 &&
      dt.getUTCDate() === day;
    return calendarValid && !Number.isNaN(Date.parse(trimmed));
  }
  return false;
}

export function validateMarkdownPayload(input: MarkdownPostPayload): MarkdownPostPayload {
  const title = input.title.trim();
  const excerpt = input.excerpt.trim();
  const publishedAt = input.publishedAt.trim();
  const body = input.body.replace(/\r\n/g, "\n").trim();

  if (!title || title.length > 180) {
    throw new Error("Title must be between 1 and 180 characters.");
  }
  if (!excerpt || excerpt.length > 400) {
    throw new Error("Excerpt must be between 1 and 400 characters.");
  }
  if (!isValidIsoDateOrDatetime(publishedAt)) {
    throw new Error("Published date must be a valid YYYY-MM-DD date or ISO timestamp with timezone.");
  }
  if (!body) {
    throw new Error("Post body cannot be empty.");
  }
  return {title, excerpt, publishedAt, body};
}

function escapeYamlString(value: string): string {
  return JSON.stringify(value);
}

function unquoteYamlString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

export function serializeMarkdownPost(input: MarkdownPostPayload): string {
  const clean = validateMarkdownPayload(input);
  return [
    "---",
    `title: ${escapeYamlString(clean.title)}`,
    `excerpt: ${escapeYamlString(clean.excerpt)}`,
    `publishedAt: ${escapeYamlString(clean.publishedAt)}`,
    "---",
    "",
    clean.body,
    "",
  ].join("\n");
}

export function parseMarkdownPost(rawContent: string): MarkdownPostPayload {
  const normalized = rawContent.replace(/\r\n/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    throw new Error("Markdown file is missing valid YAML frontmatter.");
  }
  const frontmatterText = match[1] ?? "";
  const body = (match[2] ?? "").trim();
  const fields: Record<string, string> = {};
  for (const line of frontmatterText.split("\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1);
    fields[key] = unquoteYamlString(value);
  }
  return {
    title: fields.title ?? "",
    excerpt: fields.excerpt ?? "",
    publishedAt: fields.publishedAt ?? "",
    body,
  };
}

function githubHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "rise-after-nest-site-explorer",
  };
}

function postRepoPath(slug: string): string {
  const clean = slug.trim().toLowerCase();
  if (!isValidPostSlug(clean)) {
    throw new Error("Invalid post slug. Use lowercase letters, numbers, and single hyphens.");
  }
  return `${MARKDOWN_POSTS_DIR}/${clean}.md`;
}

async function readGitHubError(response: Response): Promise<string> {
  const payload = (await response.json().catch(() => null)) as {message?: string} | null;
  if (payload?.message) return `GitHub API: ${payload.message}`;
  return `GitHub API request failed (${response.status}).`;
}

export async function listGitHubMarkdownFiles(
  env: WorkerEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubMarkdownSummary[]> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) return [];

  const url = `https://api.github.com/repos/${cfg.repo}/contents/${MARKDOWN_POSTS_DIR}?ref=${encodeURIComponent(cfg.branch)}`;
  const response = await fetchImpl(url, {headers: githubHeaders(cfg.token)});
  if (response.status === 404) return [];
  if (!response.ok) {
    throw new Error(await readGitHubError(response));
  }
  const items = (await response.json()) as Array<{
    name?: string;
    path?: string;
    sha?: string;
    type?: string;
  }>;
  if (!Array.isArray(items)) return [];
  return items
    .filter(item => item.type === "file" && typeof item.name === "string" && item.name.endsWith(".md"))
    .map(item => ({
      slug: item.name!.slice(0, -3).toLowerCase(),
      name: item.name!,
      path: item.path ?? `${MARKDOWN_POSTS_DIR}/${item.name!}`,
      sha: item.sha ?? "",
    }));
}

export async function getGitHubMarkdownPost(
  env: WorkerEnv,
  slug: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubMarkdownPost> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    throw new Error("GitHub integration is not configured (missing GITHUB_TOKEN).");
  }
  const repoPath = postRepoPath(slug);
  const cleanSlug = slug.trim().toLowerCase();
  const url = `https://api.github.com/repos/${cfg.repo}/contents/${repoPath}?ref=${encodeURIComponent(cfg.branch)}`;
  const response = await fetchImpl(url, {headers: githubHeaders(cfg.token)});
  if (response.status === 404) {
    throw new Error(`Markdown post "${cleanSlug}" not found in GitHub.`);
  }
  if (!response.ok) {
    throw new Error(await readGitHubError(response));
  }
  const data = (await response.json()) as {sha?: string; content?: string; path?: string};
  if (!data.content || !data.sha) {
    throw new Error("GitHub API returned an incomplete file response.");
  }
  const decoded = decodeUtf8Base64(data.content);
  const parsed = parseMarkdownPost(decoded);
  return {
    slug: cleanSlug,
    sha: data.sha,
    path: data.path ?? repoPath,
    ...parsed,
  };
}

export async function saveGitHubMarkdownPost(
  env: WorkerEnv,
  input: MarkdownPostPayload & {slug: string; sha?: string; commitMessage?: string},
  fetchImpl: typeof fetch = fetch,
): Promise<GitHubSaveResult> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    throw new Error("GitHub integration is not configured (missing GITHUB_TOKEN).");
  }
  const cleanSlug = input.slug.trim().toLowerCase();
  const repoPath = postRepoPath(cleanSlug);
  const markdown = serializeMarkdownPost(input);
  const action = input.sha ? "Update" : "Publish";
  const message = input.commitMessage?.trim() || `${action} travel story: ${input.title.trim()}`;

  const url = `https://api.github.com/repos/${cfg.repo}/contents/${repoPath}`;
  const response = await fetchImpl(url, {
    method: "PUT",
    headers: githubHeaders(cfg.token),
    body: JSON.stringify({
      message,
      content: encodeUtf8Base64(markdown),
      branch: cfg.branch,
      ...(input.sha ? {sha: input.sha} : {}),
    }),
  });
  if (!response.ok) {
    throw new Error(await readGitHubError(response));
  }
  const data = (await response.json()) as {
    content?: {sha?: string; path?: string};
    commit?: {sha?: string; html_url?: string};
  };
  return {
    slug: cleanSlug,
    path: data.content?.path ?? repoPath,
    sha: data.content?.sha ?? "",
    commitSha: data.commit?.sha ?? "",
    commitUrl: data.commit?.html_url ?? null,
  };
}

export async function deleteGitHubMarkdownPost(
  env: WorkerEnv,
  input: {slug: string; sha?: string; commitMessage?: string},
  fetchImpl: typeof fetch = fetch,
): Promise<{slug: string; path: string; commitSha: string; commitUrl: string | null}> {
  const cfg = getGitHubConfig(env);
  if (!cfg.configured) {
    throw new Error("GitHub integration is not configured (missing GITHUB_TOKEN).");
  }
  const cleanSlug = input.slug.trim().toLowerCase();
  const repoPath = postRepoPath(cleanSlug);

  let sha = input.sha?.trim();
  if (!sha) {
    const existing = await getGitHubMarkdownPost(env, cleanSlug, fetchImpl);
    sha = existing.sha;
  }

  const message = input.commitMessage?.trim() || `Delete travel story: ${cleanSlug}`;
  const url = `https://api.github.com/repos/${cfg.repo}/contents/${repoPath}`;
  const response = await fetchImpl(url, {
    method: "DELETE",
    headers: githubHeaders(cfg.token),
    body: JSON.stringify({
      message,
      sha,
      branch: cfg.branch,
    }),
  });
  if (!response.ok) {
    throw new Error(await readGitHubError(response));
  }
  const data = (await response.json()) as {commit?: {sha?: string; html_url?: string}};
  return {
    slug: cleanSlug,
    path: repoPath,
    commitSha: data.commit?.sha ?? "",
    commitUrl: data.commit?.html_url ?? null,
  };
}
