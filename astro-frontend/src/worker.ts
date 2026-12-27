import {handle} from "@astrojs/cloudflare/handler";
import type {ForwardableEmailMessageLike, WorkerEnv} from "./lib/admin-types.ts";
import {handleInboundEmail} from "./lib/email-router.ts";
import {
  extractBlogSlug,
  filterHiddenJournalCards,
  getHiddenPostSlugs,
  isJournalPath,
  isPostHidden,
} from "./lib/post-visibility.ts";

async function serveNotFound(request: Request, env: WorkerEnv): Promise<Response> {
  if (env.ASSETS) {
    try {
      const notFoundUrl = new URL("/404.html", request.url);
      const assetRes = await env.ASSETS.fetch(notFoundUrl);
      if (assetRes.ok) {
        const headers = new Headers(assetRes.headers);
        headers.set("Cache-Control", "no-store");
        headers.set("Content-Type", "text/html; charset=utf-8");
        return new Response(assetRes.body, {status: 404, headers});
      }
    } catch {
      // Fall through to plain 404 response.
    }
  }
  return new Response(
    "<!doctype html><html><head><title>Not Found</title></head><body><h1>404 — Off the map</h1><p><a href='/journal/'>Back to the travel journal</a></p></body></html>",
    {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    },
  );
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const workerEnv = env as unknown as WorkerEnv;
    const pathname = new URL(request.url).pathname;

    if (workerEnv.DB && (request.method === "GET" || request.method === "HEAD")) {
      const blogSlug = extractBlogSlug(pathname);
      if (blogSlug) {
        try {
          if (await isPostHidden(workerEnv.DB, blogSlug)) {
            return serveNotFound(request, workerEnv);
          }
        } catch (error) {
          console.error("Failed checking hidden post state:", error);
        }
      }

      if (isJournalPath(pathname)) {
        try {
          const hiddenSlugs = await getHiddenPostSlugs(workerEnv.DB);
          if (hiddenSlugs.size > 0) {
            const response = await handle(request, env, ctx);
            return filterHiddenJournalCards(response, hiddenSlugs);
          }
        } catch (error) {
          console.error("Failed filtering hidden journal cards:", error);
        }
      }
    }

    return handle(request, env, ctx);
  },

  async email(message: ForwardableEmailMessageLike, env: Env, _ctx: ExecutionContext): Promise<void> {
    const workerEnv = env as unknown as WorkerEnv;
    if (!workerEnv.DB) {
      message.setReject("Mail routing database unavailable");
      throw new Error("DB binding is required for inbound email routing.");
    }
    const emailDomain = workerEnv.EMAIL_DOMAIN?.trim() || "riseafternest.com";
    await handleInboundEmail(message, workerEnv.DB, emailDomain, workerEnv.EMAIL);
  },
};
