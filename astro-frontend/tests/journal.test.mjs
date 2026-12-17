import assert from "node:assert/strict";
import {readdir, readFile} from "node:fs/promises";
import test from "node:test";

const site = new URL("../dist/client/", import.meta.url);
const read = path => readFile(new URL(path, site), "utf8");
const journal = await read("journal/index.html");
const links = [...journal.matchAll(/<h3><a href="\/blog\/([^"/]+)\/?">/g)].map(match => match[1]);

test("every story has one card and a working article, newest first", async () => {
  const pages = await readdir(new URL("blog/", site));
  assert.deepEqual([...links].sort(), pages.sort());
  let previous = Infinity;
  for (const slug of links) {
    const html = await read(`blog/${slug}/index.html`);
    const date = html.match(/<meta property="article:published_time" content="([^"]+)"/)?.[1];
    assert.ok(Date.parse(date) <= previous, `Check the publication date and order of ${slug}`);
    previous = Date.parse(date);
    assert.match(html, /class="postBody">\s*<\w/);
    assert.match(html, /href="\/journal\/">← Back to the travel journal/);
  }
});

test("existing links from the Nassau destination still reach Sanity stories", async () => {
  const nassau = await read("destinations/nassau/index.html");
  const slug = "six-days-in-paradise2";
  assert.ok(nassau.includes(`href="/blog/${slug}/"`));
  assert.ok(links.includes(slug));
  const html = await read(`blog/${slug}/index.html`);
  assert.match(html, /<div class="postBody">[\s\S]*?<p>/);
  assert.match(html, /cdn\.sanity\.io\/images\//);
});

test("each GitHub Markdown file produces a journal entry and a canonical URL", async () => {
  const files = await readdir(new URL("../src/content/posts/", import.meta.url));
  for (const file of files.filter(name => name.endsWith(".md"))) {
    const slug = file.slice(0, -3);
    assert.ok(links.includes(slug), `Missing ${file} in the journal`);
    const html = await read(`blog/${slug}/index.html`);
    assert.ok(html.includes(`rel="canonical" href="https://riseafternest.com/blog/${slug}/"`));
  }
});

test("preview renders the Markdown fixture once and preserves the Sanity story", async () => {
  const slug = "before-the-first-boat";
  assert.equal(links.filter(link => link === slug).length, 1);
  assert.ok(links.indexOf(slug) < links.indexOf("six-days-in-paradise2"));
  const html = await read(`blog/${slug}/index.html`);
  assert.match(html, /<h1>Before the First Boat<\/h1>/);
  assert.match(html, /<h2[^>]*>A few minutes to spare<\/h2>/);
  assert.match(html, /<em>This fictional travel note/);
  assert.ok((await read("sitemap-0.xml")).includes(`/blog/${slug}/`));
});
