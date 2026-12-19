import {createHash} from "node:crypto";
import {readdir, readFile} from "node:fs/promises";

// Fail the static build if Markdown references a missing or changed public copy.
const posts = new URL("../src/content/posts/", import.meta.url);
for (const name of await readdir(posts)) {
  if (!name.endsWith(".md")) continue;
  const slug = name.slice(0, -3);
  const markdown = await readFile(new URL(name, posts), "utf8");
  const refs = [...markdown.matchAll(/\/images\/markiva\/([a-z0-9-]+)\/([1-6])-([a-f0-9]{64})\.jpg/g)];
  if (refs.length !== markdown.split("/images/markiva/").length - 1) throw Error("Invalid photo path in " + name);
  for (const [i, [path, directory, position, digest]] of refs.entries()) {
    if (directory !== slug || Number(position) !== i + 1) throw Error("Invalid photo order in " + name);
    const bytes = await readFile(new URL("../public" + path, import.meta.url));
    if (createHash("sha256").update(bytes).digest("hex") !== digest) throw Error("Photo changed in " + name);
  }
}
