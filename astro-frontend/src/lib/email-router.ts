import PostalMime from "postal-mime";
import {
  normalizeEmail,
  type D1DatabaseLike,
  type EmailAddressLike,
  type EmailAttachmentLike,
  type ForwardableEmailMessageLike,
  type SendEmailBindingLike,
} from "./admin-types.ts";
import {getRoleByAlias, insertEmailLog} from "./roles-repo.ts";

export interface EmailRoutingDecision {
  status:
    | "forwarded"
    | "rejected_unmapped"
    | "rejected_disabled"
    | "rejected_unassigned"
    | "rejected_unverified"
    | "error";
  mode?: "relay" | "forward" | "forward_fallback";
  targetEmail?: string;
  roleId?: string;
  roleName?: string;
  errorMessage?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .trim();
}

function formatPrefixedSubject(roleName: string, rawSubject: string): string {
  const base = rawSubject.trim() || "(no subject)";
  if (/^\[Rise After Nest\b/i.test(base)) return base;
  return `[Rise After Nest · ${roleName}] ${base}`;
}

function toEmailAddressOrString(email: string, name?: string): string | EmailAddressLike {
  const cleanEmail = email.trim();
  const cleanName = name?.trim() ?? "";
  return cleanName ? {email: cleanEmail, name: cleanName} : cleanEmail;
}

function insertRelayBannerIntoHtml(originalHtml: string, bannerHtml: string): string {
  if (/<body\b[^>]*>/i.test(originalHtml)) {
    return originalHtml.replace(/<body\b[^>]*>/i, match => `${match}${bannerHtml}`);
  }
  return `${bannerHtml}${originalHtml}`;
}

export async function handleInboundEmail(
  message: ForwardableEmailMessageLike,
  db: D1DatabaseLike,
  emailDomain = "riseafternest.com",
  emailSender?: SendEmailBindingLike,
): Promise<EmailRoutingDecision> {
  const fromAddress = normalizeEmail(message.from);
  const toAddress = normalizeEmail(message.to);
  const subject = message.headers.get("subject") ?? "";
  const domain = emailDomain.trim().toLowerCase();

  const atIndex = toAddress.lastIndexOf("@");
  const localPart = atIndex > 0 ? toAddress.slice(0, atIndex) : "";
  const recipientDomain = atIndex > 0 ? toAddress.slice(atIndex + 1) : "";

  if (!localPart || recipientDomain !== domain) {
    message.setReject("Address not found");
    await insertEmailLog(db, {
      fromAddress,
      toAddress,
      subject,
      status: "rejected_unmapped",
      errorMessage: `Unexpected recipient domain: ${recipientDomain || "(none)"}`,
    });
    return {status: "rejected_unmapped"};
  }

  const role = await getRoleByAlias(db, localPart);
  if (!role) {
    message.setReject("Address not found");
    await insertEmailLog(db, {
      fromAddress,
      toAddress,
      subject,
      status: "rejected_unmapped",
    });
    return {status: "rejected_unmapped"};
  }

  if (!role.forwardingEnabled) {
    message.setReject("Mailbox disabled");
    await insertEmailLog(db, {
      fromAddress,
      toAddress,
      roleId: role.id,
      roleName: role.name,
      targetEmail: role.targetEmail,
      subject,
      status: "rejected_disabled",
    });
    return {status: "rejected_disabled", roleId: role.id, roleName: role.name};
  }

  if (!role.targetEmail) {
    message.setReject("Mailbox unassigned");
    await insertEmailLog(db, {
      fromAddress,
      toAddress,
      roleId: role.id,
      roleName: role.name,
      subject,
      status: "rejected_unassigned",
    });
    return {status: "rejected_unassigned", roleId: role.id, roleName: role.name};
  }

  if (role.verificationStatus !== "verified") {
    message.setReject("Recipient address pending verification");
    await insertEmailLog(db, {
      fromAddress,
      toAddress,
      roleId: role.id,
      roleName: role.name,
      targetEmail: role.targetEmail,
      subject,
      status: "rejected_unverified",
      errorMessage: `Destination verification status is ${role.verificationStatus}.`,
    });
    return {
      status: "rejected_unverified",
      roleId: role.id,
      roleName: role.name,
      targetEmail: role.targetEmail,
    };
  }

  const forwardHeaders = new Headers({
    "X-RiseAfterNest-Role": role.name,
    "X-Original-Recipient": toAddress,
  });

  if (emailSender && message.raw) {
    let rawBuffer: ArrayBuffer | null = null;
    try {
      rawBuffer = await new Response(message.raw).arrayBuffer();
      const parsed = await PostalMime.parse(rawBuffer);

      const baseSubject = parsed.subject || subject || "(no subject)";
      const prefixedSubject = formatPrefixedSubject(role.name, baseSubject);

      const origEmail = parsed.from?.address?.trim() || fromAddress;
      const origName = parsed.from?.name?.trim() || "";
      const senderDisplay = origName ? `${origName} <${origEmail}>` : origEmail;

      const replyCandidate = parsed.replyTo?.find(entry => Boolean(entry.address?.trim()));
      const replyTo = replyCandidate?.address
        ? toEmailAddressOrString(replyCandidate.address, replyCandidate.name)
        : toEmailAddressOrString(origEmail, origName);

      const plainBody =
        parsed.text || (parsed.html ? stripHtmlTags(parsed.html) : "") || "(empty message)";
      const textHeader = `[Forwarded from ${toAddress} (${role.name}) | Original sender: ${senderDisplay}]\n\n`;
      const text = `${textHeader}${plainBody}`;

      const bannerHtml =
        `<div style="font-family:system-ui,-apple-system,sans-serif;font-size:12px;color:#24423b;background:#fff8e8;border:1px solid #24423b33;border-left:4px solid #df573b;padding:8px 12px;margin:0 0 16px 0;border-radius:4px;">` +
        `<strong>Rise After Nest</strong> &middot; Forwarded from <code>${escapeHtml(toAddress)}</code> (${escapeHtml(role.name)})<br />` +
        `<strong>Original sender:</strong> ${escapeHtml(senderDisplay)}` +
        `</div>`;

      const html = parsed.html
        ? insertRelayBannerIntoHtml(parsed.html, bannerHtml)
        : `${bannerHtml}<div style="font-family:system-ui,-apple-system,sans-serif;font-size:14px;line-height:1.6;color:#222;white-space:pre-wrap;">${escapeHtml(plainBody)}</div>`;

      const attachments: EmailAttachmentLike[] = (parsed.attachments ?? []).map(att => {
        const mapped: EmailAttachmentLike = {
          content: att.content,
          filename: att.filename || "attachment",
          type: att.mimeType || "application/octet-stream",
          disposition: att.disposition === "inline" ? "inline" : "attachment",
        };
        if (att.contentId) {
          mapped.contentId = att.contentId.replace(/^<|>$/g, "");
        }
        return mapped;
      });

      await emailSender.send({
        to: role.targetEmail,
        from: {email: toAddress, name: `Rise After Nest (${role.name})`},
        replyTo,
        subject: prefixedSubject,
        text,
        html,
        ...(attachments.length > 0 ? {attachments} : {}),
        headers: {
          "X-RiseAfterNest-Role": role.name,
          "X-Original-Recipient": toAddress,
          "X-Original-Sender": fromAddress,
        },
      });

      await insertEmailLog(db, {
        fromAddress,
        toAddress,
        roleId: role.id,
        roleName: role.name,
        targetEmail: role.targetEmail,
        subject: prefixedSubject,
        status: "forwarded",
      });
      return {
        status: "forwarded",
        mode: "relay",
        roleId: role.id,
        roleName: role.name,
        targetEmail: role.targetEmail,
      };
    } catch (relayError) {
      console.warn(
        "Email Sending relay failed; falling back to raw message.forward():",
        relayError instanceof Error ? relayError.message : relayError,
      );
      try {
        await message.forward(role.targetEmail, forwardHeaders);
        await insertEmailLog(db, {
          fromAddress,
          toAddress,
          roleId: role.id,
          roleName: role.name,
          targetEmail: role.targetEmail,
          subject,
          status: "forwarded",
          errorMessage: `Relayed via forward() fallback: ${relayError instanceof Error ? relayError.message : "send failed"}`,
        });
        return {
          status: "forwarded",
          mode: "forward_fallback",
          roleId: role.id,
          roleName: role.name,
          targetEmail: role.targetEmail,
        };
      } catch (fallbackError) {
        const errorMessage =
          fallbackError instanceof Error ? fallbackError.message : "Forwarding failed";
        await insertEmailLog(db, {
          fromAddress,
          toAddress,
          roleId: role.id,
          roleName: role.name,
          targetEmail: role.targetEmail,
          subject,
          status: "error",
          errorMessage,
        });
        throw fallbackError;
      }
    }
  }

  try {
    await message.forward(role.targetEmail, forwardHeaders);
    await insertEmailLog(db, {
      fromAddress,
      toAddress,
      roleId: role.id,
      roleName: role.name,
      targetEmail: role.targetEmail,
      subject,
      status: "forwarded",
    });
    return {
      status: "forwarded",
      mode: "forward",
      roleId: role.id,
      roleName: role.name,
      targetEmail: role.targetEmail,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Forwarding failed";
    await insertEmailLog(db, {
      fromAddress,
      toAddress,
      roleId: role.id,
      roleName: role.name,
      targetEmail: role.targetEmail,
      subject,
      status: "error",
      errorMessage,
    });
    throw error;
  }
}
