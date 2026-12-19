import type {MarkdownInstance} from "astro";
import {z} from "astro/zod";
import {getPosts, type Post} from "./sanity";

const metadata = z.strictObject({
  title: z.string().trim().min(1),
  excerpt: z.string().trim().min(1),
  featuredImage: z.string().optional(),
  featuredAlt: z.string().trim().min(1).optional(),
  publishedAt: z.union([z.iso.date(), z.iso.datetime({offset: true}), z.date()])
    .transform(value => new Date(value).toISOString()),
});

type MarkdownPost = MarkdownInstance<Record<string, unknown>>;
export type JournalPost = Post & {Content?: MarkdownPost["Content"]; featuredImage?: string; featuredAlt?: string};

const files = import.meta.glob<MarkdownPost>("../content/posts/*.md", {eager: true});

function readMarkdown(path: string, file: MarkdownPost): JournalPost {
  const slug = path.slice(path.lastIndexOf("/") + 1, -3);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new Error(`Invalid post filename: ${path}. Use lowercase words separated by hyphens.`);
  }
  const result = metadata.safeParse(file.frontmatter);
  if (!result.success) throw new Error(`Invalid post metadata in ${path}: ${result.error.message}`);
  if (!file.rawContent().trim()) throw new Error(`Empty post body in ${path}`);
  const {featuredImage, featuredAlt} = result.data;
  if ((featuredImage === undefined) !== (featuredAlt === undefined) ||
      (featuredImage !== undefined && !new RegExp("^/images/markiva/" + slug + "/1-[a-f0-9]{64}[.]jpg$").test(featuredImage))) {
    throw new Error("Check the featured image path and alt text in " + path);
  }
  return {...result.data, slug, Content: file.Content};
}

async function loadJournalPosts(): Promise<JournalPost[]> {
  const markdown = Object.entries(files).map(([path, file]) => readMarkdown(path, file));
  const posts = [...(await getPosts()), ...markdown];
  const seen = new Set<string>();
  for (const {slug} of posts) {
    const key = slug.toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate post slug: ${slug}. Each /blog/ URL must be unique.`);
    seen.add(key);
  }
  return posts.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}

// Use one snapshot for the index and every article in a static build.
let snapshot: Promise<JournalPost[]> | undefined;
export function getJournalPosts() {
  if (import.meta.env.DEV) return loadJournalPosts();
  return snapshot ??= loadJournalPosts();
}
