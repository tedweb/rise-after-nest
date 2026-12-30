import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {STATIC_SITE_ROUTES} from "../src/lib/site-map.ts";

const distRoot = new URL("../dist/client/", import.meta.url);

test("builds the Rise After Nest scrapbook homepage with production metadata", async () => {
  const html = await readFile(new URL("index.html", distRoot), "utf8");

  assert.match(html, /<title>Rise After Nest \| Travel stories for the next chapter<\/title>/);
  assert.match(html, /Grown kids/);
  assert.match(html, /THE RISE REVIEW/);
  assert.doesNotMatch(html, /Oh, the places we’ll go/);
  assert.ok(html.indexOf("THE RISE REVIEW") < html.indexOf("EXPLORE BY PLACE"));
  assert.match(html, /https:\/\/riseafternest\.com\/og\.png/);
  assert.match(html, /href="\/journal\/"/);
});

test("emits the complete travel-blog sitemap", async () => {
  const pages = await Promise.all([
    "journal/index.html",
    "destinations/index.html",
    "destinations/nassau/index.html",
    "destinations/key-largo/index.html",
    "rise-reviews/index.html",
    "about/index.html",
    "follow-along/index.html",
  ].map(path => readFile(new URL(path, distRoot), "utf8")));
  assert.match(pages[0], /Stories worth writing home about/);
  assert.match(pages[4], /The Rise Review/);
  assert.match(pages[5], /The story is just getting good/);
  assert.match(pages[6], /id="contact-form"/);
  assert.match(pages[6], /id="contact-turnstile"/);
});

test("emits the custom not-found page and crawler files", async () => {
  const [notFound, robots, sitemap] = await Promise.all([
    readFile(new URL("404.html", distRoot), "utf8"),
    readFile(new URL("robots.txt", distRoot), "utf8"),
    readFile(new URL("sitemap-index.xml", distRoot), "utf8"),
  ]);

  assert.match(notFound, /OFF THE MAP/);
  assert.match(robots, /Sitemap: https:\/\/riseafternest\.com\/sitemap-index\.xml/);
  assert.match(sitemap, /sitemap-0\.xml/);
});

test("Site Explorer STATIC_SITE_ROUTES covers every non-blog URL in sitemap-0.xml", async () => {
  const sitemapXml = await readFile(new URL("sitemap-0.xml", distRoot), "utf8");
  const urls = [...sitemapXml.matchAll(/<loc>https:\/\/riseafternest\.com([^<]+)<\/loc>/g)].map(m => m[1]);
  const nonBlog = urls.filter(path => !path.startsWith("/blog/"));
  const registered = new Set(STATIC_SITE_ROUTES.map(r => r.path));
  for (const path of nonBlog) {
    assert.ok(registered.has(path), `Missing ${path} in STATIC_SITE_ROUTES`);
  }
});
