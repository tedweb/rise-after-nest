import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {join} from "node:path";

// Build a disposable site so fixtures never enter the real journal or deployment output.
const fixture = await readFile(new URL("./fixtures/before-the-first-boat.md", import.meta.url), "utf8");

await mkdir(".tmp-config", {recursive: true});
const cwd = await mkdtemp(".tmp-config/preview-");
try {
  for (const path of ["src", "tests", "public", "scripts", "astro.config.mjs", "package.json", "tsconfig.json", "wrangler.jsonc"]) {
    await cp(path, join(cwd, path), {recursive: true});
  }
  const post = slug => join(cwd, "src/content/posts", slug + ".md");
  const sample = post("before-the-first-boat");
  await writeFile(sample, fixture);
  execFileSync("npm", ["test"], {cwd, stdio: "inherit"});
  const html = await readFile(join(cwd, "dist/client/blog/before-the-first-boat/index.html"), "utf8");
  assert.match(html, /<h1>Before the First Boat<\/h1>/);
  assert.match(html, /<h2[^>]*>A few minutes to spare<\/h2>/);
  assert.match(html, /<em>This fictional travel note/);

  function expectFailure(message) {
    assert.throws(
      () => execFileSync("astro", ["build"], {cwd, stdio: "pipe"}),
      error => message.test(error.stdout + error.stderr),
    );
  }
  await writeFile(sample, fixture.replace("2026-12-17", "2026-02-31"));
  expectFailure(/Invalid post metadata/);
  await rm(sample);
  await writeFile(post("six-days-in-paradise2"), fixture);
  expectFailure(/Duplicate post slug: six-days-in-paradise2/);
  console.log("Markdown render, invalid date and duplicate Sanity slug checks passed.");
} finally {
  await rm(cwd, {recursive: true, force: true});
}
