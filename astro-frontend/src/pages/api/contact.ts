import type {APIRoute} from "astro";
import {env} from "cloudflare:workers";
import type {ContactSubmissionRecord, RoleRecord} from "../../lib/admin-types.ts";
import {jsonResponse, mapDbError, requireDb} from "../../lib/api-utils.ts";
import {
  createContactSubmission,
  updateContactNotificationResult,
  validateContactInput,
} from "../../lib/contact-repo.ts";
import {listRoles} from "../../lib/roles-repo.ts";
import {CONTACT_TURNSTILE_ACTION} from "../../lib/turnstile-config.ts";
import {hashClientIp, parseAllowedHostnames, verifyTurnstileToken} from "../../lib/turnstile.ts";

export const prerender = false;

interface RawContactPayload {
  name?: unknown;
  email?: unknown;
  subject?: unknown;
  message?: unknown;
  website?: unknown;
  turnstileToken?: unknown;
  "cf-turnstile-response"?: unknown;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function parseContactRequest(request: Request): Promise<RawContactPayload | null> {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  try {
    if (contentType.includes("application/json")) {
      const parsed: unknown = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      return parsed as RawContactPayload;
    }
    if (
      contentType.includes("application/x-www-form-urlencoded") ||
      contentType.includes("multipart/form-data")
    ) {
      const form = await request.formData();
      return {
        name: form.get("name"),
        email: form.get("email"),
        subject: form.get("subject"),
        message: form.get("message"),
        website: form.get("website"),
        turnstileToken: form.get("turnstileToken"),
        "cf-turnstile-response": form.get("cf-turnstile-response"),
      };
    }
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as RawContactPayload;
  } catch {
    return null;
  }
}

function pickAlertRecipient(roles: RoleRecord[]): RoleRecord | null {
  const verifiedWithEmail = roles.filter(
    role => Boolean(role.targetEmail) && role.verificationStatus === "verified",
  );
  if (verifiedWithEmail.length === 0) return null;

  const helloRole = verifiedWithEmail.find(
    role => role.aliasLocalPart === "hello" && role.forwardingEnabled,
  );
  if (helloRole) return helloRole;

  const adminRole = verifiedWithEmail.find(role => role.aliasLocalPart === "admin");
  if (adminRole) return adminRole;

  const inboxRole = verifiedWithEmail.find(role => role.permissions.includes("inbox"));
  if (inboxRole) return inboxRole;

  return verifiedWithEmail[0];
}

async function sendContactAlertEmail(
  submission: ContactSubmissionRecord,
  emailDomain: string,
): Promise<{notifiedTo: string | null; notificationError: string | null}> {
  if (!env.DB) {
    return {notifiedTo: null, notificationError: "Database unavailable for role lookup."};
  }
  if (!env.EMAIL) {
    return {notifiedTo: null, notificationError: "Email sending binding is not configured."};
  }

  let recipient: RoleRecord | null = null;
  try {
    const roles = await listRoles(env.DB);
    recipient = pickAlertRecipient(roles);
  } catch (error) {
    return {
      notifiedTo: null,
      notificationError:
        error instanceof Error ? error.message : "Failed to load verified role recipients.",
    };
  }

  if (!recipient?.targetEmail) {
    return {
      notifiedTo: null,
      notificationError: "No verified role email configured for alerts.",
    };
  }

  const subjectLine = `[Rise After Nest · Contact] ${
    submission.subject || `New message from ${submission.name}`
  }`;
  const inboxUrl = `https://${emailDomain}/admin/inbox/`;
  const text = [
    `New contact form submission on Rise After Nest:`,
    ``,
    `From: ${submission.name} <${submission.email}>`,
    `Subject: ${submission.subject || "(no subject)"}`,
    `Submitted: ${submission.createdAt}`,
    ``,
    submission.message,
    ``,
    `---`,
    `Manage in Admin Inbox: ${inboxUrl}`,
  ].join("\n");

  const html =
    `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:600px;color:#24423b;background:#fffdf7;border:2px solid #24423b;padding:24px;border-radius:6px;">` +
    `<p style="margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:#df573b;">Rise After Nest &middot; Contact Form</p>` +
    `<h2 style="margin:0 0 16px;font-size:22px;line-height:1.2;">${escapeHtml(
      submission.subject || `New message from ${submission.name}`,
    )}</h2>` +
    `<p style="margin:0 0 6px;font-size:14px;"><strong>From:</strong> ${escapeHtml(
      submission.name,
    )} &lt;<a href="mailto:${escapeHtml(submission.email)}" style="color:#24423b;">${escapeHtml(
      submission.email,
    )}</a>&gt;</p>` +
    `<p style="margin:0 0 18px;font-size:12px;color:#4e655e;"><strong>Submitted:</strong> ${escapeHtml(
      submission.createdAt,
    )}</p>` +
    `<div style="background:#fff8e8;border:1px solid #24423b33;border-left:4px solid #df573b;padding:14px 16px;font-size:14px;line-height:1.6;white-space:pre-wrap;">${escapeHtml(
      submission.message,
    )}</div>` +
    `<p style="margin:20px 0 0;font-size:13px;"><a href="${escapeHtml(
      inboxUrl,
    )}" style="display:inline-block;background:#24423b;color:#fff8e8;text-decoration:none;font-weight:700;padding:10px 16px;border-radius:4px;">Open Admin Inbox &rarr;</a></p>` +
    `</div>`;

  try {
    await env.EMAIL.send({
      to: recipient.targetEmail,
      from: {email: `hello@${emailDomain}`, name: "Rise After Nest Contact Form"},
      replyTo: {email: submission.email, name: submission.name},
      subject: subjectLine,
      text,
      html,
      headers: {
        "X-RiseAfterNest-Source": "contact-form",
        "X-RiseAfterNest-Submission-Id": submission.id,
      },
    });
    return {notifiedTo: recipient.targetEmail, notificationError: null};
  } catch (error) {
    return {
      notifiedTo: null,
      notificationError:
        error instanceof Error ? error.message : "Failed to send contact alert email.",
    };
  }
}

export const POST: APIRoute = async ({request}) => {
  const payload = await parseContactRequest(request);
  if (!payload) {
    return jsonResponse({error: "Invalid request body."}, 400);
  }

  const honeypot = typeof payload.website === "string" ? payload.website.trim() : "";
  if (honeypot) {
    return jsonResponse({ok: true, id: "ignored"}, 200);
  }

  let validated;
  try {
    validated = validateContactInput(payload);
  } catch (error) {
    return jsonResponse(
      {error: error instanceof Error ? error.message : "Please check your form details."},
      400,
    );
  }

  const rawToken =
    typeof payload.turnstileToken === "string"
      ? payload.turnstileToken
      : typeof payload["cf-turnstile-response"] === "string"
        ? payload["cf-turnstile-response"]
        : "";
  const clientIp = request.headers.get("CF-Connecting-IP");
  const expectedHostnames = parseAllowedHostnames(env.TURNSTILE_HOSTNAMES);

  const verification = await verifyTurnstileToken({
    token: rawToken,
    secret: env.TURNSTILE_SECRET,
    expectedAction: CONTACT_TURNSTILE_ACTION,
    expectedHostnames,
    remoteIp: clientIp,
  });

  if (!verification.ok) {
    return jsonResponse(
      {error: "Human verification failed. Please complete the challenge and try again."},
      403,
    );
  }

  const dbMissing = requireDb(env);
  if (dbMissing) return dbMissing;

  try {
    const ipHash = clientIp ? await hashClientIp(clientIp) : null;
    const userAgent = request.headers.get("user-agent")?.slice(0, 250) ?? null;
    const submission = await createContactSubmission(env.DB!, {
      ...validated,
      ipHash,
      userAgent,
    });

    const emailDomain = env.EMAIL_DOMAIN?.trim() || "riseafternest.com";
    const alertResult = await sendContactAlertEmail(submission, emailDomain);
    try {
      await updateContactNotificationResult(env.DB!, submission.id, alertResult);
    } catch (error) {
      console.error("Failed recording contact notification result:", error);
    }

    return jsonResponse({ok: true, id: submission.id}, 201);
  } catch (error) {
    return mapDbError(error);
  }
};
