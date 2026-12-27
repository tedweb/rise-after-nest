import {defineMiddleware} from "astro:middleware";
import {authenticateRequest, resolveAdminUser, verifySameOrigin} from "./lib/auth.ts";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isAdminPath(pathname: string): boolean {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/api/admin" ||
    pathname.startsWith("/api/admin/")
  );
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api/admin" || pathname.startsWith("/api/admin/");
}

function securityHeaders(base?: HeadersInit): Headers {
  const headers = new Headers(base);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Robots-Tag", "noindex, nofollow");
  return headers;
}

function renderStatusPage(title: string, message: string, detail?: string): string {
  const escapedDetail = detail
    ? `<p style="font-size:.88rem;color:#52665f;margin-top:1rem">${detail
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")}</p>`
    : "";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>${title} | Rise After Nest Admin</title>
  </head>
  <body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fff8e8;color:#24423b;font-family:system-ui,-apple-system,sans-serif;padding:2rem">
    <main style="max-width:520px;background:#fffdf7;border:2px solid #24423b;box-shadow:6px 6px 0 #24423b;padding:2.5rem">
      <p style="margin:0 0 .75rem;font-size:.7rem;font-weight:700;letter-spacing:.14em;color:#df573b">RISE AFTER NEST · ADMIN</p>
      <h1 style="margin:0 0 1rem;font-size:2rem;line-height:1.1">${title}</h1>
      <p style="margin:0;line-height:1.6">${message}</p>
      ${escapedDetail}
      <p style="margin:2rem 0 0"><a href="/" style="color:#24423b;font-weight:700">← Back to riseafternest.com</a></p>
    </main>
  </body>
</html>`;
}

export const onRequest = defineMiddleware(async (context, next) => {
  const {pathname} = context.url;
  if (!isAdminPath(pathname)) {
    return next();
  }

  const {env: cfEnv} = await import("cloudflare:workers");
  const apiRequest = isApiPath(pathname);

  const identity = await authenticateRequest(context.request, cfEnv);
  if (!identity) {
    if (apiRequest) {
      return new Response(
        JSON.stringify({error: "Authentication required."}),
        {status: 401, headers: securityHeaders({"Content-Type": "application/json"})},
      );
    }
    return new Response(
      renderStatusPage(
        "Sign-in required",
        "This area is protected by Cloudflare Access. Sign in to continue.",
        "For local development, copy .dev.vars.example to .dev.vars and set DEV_ADMIN_EMAIL.",
      ),
      {status: 401, headers: securityHeaders({"Content-Type": "text/html; charset=utf-8"})},
    );
  }

  const user = await resolveAdminUser(identity, cfEnv.DB, cfEnv);
  if (user.permissions.length === 0) {
    if (apiRequest) {
      return new Response(
        JSON.stringify({error: "Your account does not have access to any admin sections."}),
        {status: 403, headers: securityHeaders({"Content-Type": "application/json"})},
      );
    }
    return new Response(
      renderStatusPage(
        "Access denied",
        "You are signed in, but no admin permissions are assigned to your email address.",
        `Signed in as: ${user.email}`,
      ),
      {status: 403, headers: securityHeaders({"Content-Type": "text/html; charset=utf-8"})},
    );
  }

  if (apiRequest && MUTATING_METHODS.has(context.request.method.toUpperCase())) {
    if (!verifySameOrigin(context.request)) {
      return new Response(
        JSON.stringify({error: "Invalid request origin."}),
        {status: 403, headers: securityHeaders({"Content-Type": "application/json"})},
      );
    }
  }

  context.locals.adminUser = user;
  const response = await next();
  try {
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    return response;
  } catch {
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: securityHeaders(response.headers),
    });
  }
});
