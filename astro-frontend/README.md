# Rise After Nest Astro frontend

The production travel site is built with Astro, with a React island for the interactive trip map and a Travel Journal combining Markdown from GitHub with published Sanity posts.

## Local development

```sh
npm install
npm run dev
```

Copy `.env.example` to `.env` only when you need to target a different public Sanity project or dataset.

## Publish a travel story

Add one Markdown file in `astro-frontend/src/content/posts/`. The filename sets the URL. For example, `before-the-first-boat.md` appears at `/blog/before-the-first-boat/` and in `/journal/`, newest first. Use lowercase letters, digits and single hyphens. Each slug must be unique across Markdown and Sanity.

```markdown
---
title: "Before the First Boat"
excerpt: "An early walk along the docks."
publishedAt: "2026-12-17"
---

The harbor was still asleep.

## At the pier

A pelican kept watch.
```

Include all three fields. Use a quoted ISO date or a timestamp with a time zone. The date controls display and sorting. Every file in this folder ending in `.md` is published on build, even if dated in the future. Keep drafts, private notes and credentials out of this public repository.

For an optional featured photo, include both `featuredImage` and `featuredAlt` above the closing line of front matter. Markiva uses `/images/markiva/<slug>/1-<sha256>.jpg` for the card and article header. Omit both fields for a text header. Inline photos use ordinary Markdown image syntax with alt text. Number the files in reading order from 1, including the featured photo if present. Commit only the reviewed JPEG copies under `astro-frontend/public/images/markiva/<slug>/` with the Markdown. The build checks that each referenced file matches its SHA-256 digest. All of these files are public.

Check the branch preview before merging. Verify the journal card, article body and an existing Sanity story. A Sanity read failure or duplicate URL stops the build to protect existing stories.

## Validation

```sh
npm test
```

This runs type checks, builds the site and verifies the HTML and metadata. Run `npm run test:markdown` for a disposable copy that adds a sample, checks rendering and verifies failures for an invalid date and a duplicate Sanity slug. Both commands need read access to the public Sanity dataset.

## Cloudflare deployment

The targeted Worker is declared in `wrangler.jsonc`. For a manual deployment:

```sh
npm run deploy
```

For Workers Builds, use `astro-frontend` as the root directory, `npm run build` as the build command, and `npx wrangler deploy` as the deploy command.

GitHub pushes trigger Workers Builds for connected branches. Use a preview build for test articles. Keep the Sanity publish webhook for changes made in Studio. Markdown publishing needs no Sanity write or extra deploy hook.
