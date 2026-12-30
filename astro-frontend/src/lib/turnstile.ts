const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MAX_TOKEN_LENGTH = 2048;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface TurnstileVerificationOptions {
  token: string;
  secret: string | undefined;
  expectedAction: string;
  expectedHostnames: Set<string>;
  remoteIp?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface TurnstileVerificationResult {
  ok: boolean;
  hostname?: string;
  action?: string;
  errorCodes: string[];
  reason?: string;
}

interface SiteverifyResponseBody {
  success?: unknown;
  action?: unknown;
  hostname?: unknown;
  "error-codes"?: unknown;
}

export function parseAllowedHostnames(raw: string | undefined): Set<string> {
  const hostnames = new Set<string>();
  if (!raw) return hostnames;
  for (const part of raw.split(",")) {
    const clean = part.trim().toLowerCase();
    if (clean) hostnames.add(clean);
  }
  return hostnames;
}

export async function verifyTurnstileToken(
  options: TurnstileVerificationOptions,
): Promise<TurnstileVerificationResult> {
  const secret = options.secret?.trim() ?? "";
  if (!secret) {
    return {
      ok: false,
      errorCodes: ["missing-input-secret"],
      reason: "Turnstile secret is not configured.",
    };
  }

  if (options.expectedHostnames.size === 0) {
    return {
      ok: false,
      errorCodes: ["missing-expected-hostnames"],
      reason: "Allowed Turnstile hostnames are not configured.",
    };
  }

  const token = typeof options.token === "string" ? options.token.trim() : "";
  if (!token || token.length > MAX_TOKEN_LENGTH) {
    return {
      ok: false,
      errorCodes: ["invalid-input-response"],
      reason: "Missing or invalid Turnstile token.",
    };
  }

  const params = new URLSearchParams({
    secret,
    response: token,
  });
  const remoteIp = options.remoteIp?.trim();
  if (remoteIp) {
    params.set("remoteip", remoteIp);
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(SITEVERIFY_URL, {
      method: "POST",
      headers: {"Content-Type": "application/x-www-form-urlencoded"},
      body: params,
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (error) {
    return {
      ok: false,
      errorCodes: ["siteverify-error"],
      reason: error instanceof Error ? error.message : "Turnstile verification request failed.",
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      errorCodes: ["siteverify-http-error"],
      reason: `Turnstile verification returned HTTP ${response.status}.`,
    };
  }

  let data: SiteverifyResponseBody;
  try {
    data = (await response.json()) as SiteverifyResponseBody;
  } catch {
    return {
      ok: false,
      errorCodes: ["siteverify-invalid-json"],
      reason: "Turnstile verification returned invalid JSON.",
    };
  }

  const errorCodes = Array.isArray(data["error-codes"])
    ? data["error-codes"].filter((code): code is string => typeof code === "string")
    : [];

  if (data.success !== true) {
    return {
      ok: false,
      errorCodes: errorCodes.length > 0 ? errorCodes : ["verification-failed"],
      reason: "Turnstile challenge was not accepted.",
    };
  }

  const action = typeof data.action === "string" ? data.action : "";
  if (action !== options.expectedAction) {
    return {
      ok: false,
      action,
      errorCodes: ["action-mismatch"],
      reason: "Turnstile action mismatch.",
    };
  }

  const hostname = typeof data.hostname === "string" ? data.hostname.toLowerCase() : "";
  if (!hostname || !options.expectedHostnames.has(hostname)) {
    return {
      ok: false,
      action,
      hostname,
      errorCodes: ["hostname-mismatch"],
      reason: "Turnstile hostname is not allowed.",
    };
  }

  return {
    ok: true,
    action,
    hostname,
    errorCodes,
  };
}

export async function hashClientIp(ip: string): Promise<string> {
  const bytes = new TextEncoder().encode(ip.trim());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += view[i].toString(16).padStart(2, "0");
  }
  return hex;
}
