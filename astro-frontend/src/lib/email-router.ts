import {
  normalizeEmail,
  type D1DatabaseLike,
  type ForwardableEmailMessageLike,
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
  targetEmail?: string;
  roleId?: string;
  roleName?: string;
  errorMessage?: string;
}

export async function handleInboundEmail(
  message: ForwardableEmailMessageLike,
  db: D1DatabaseLike,
  emailDomain = "riseafternest.com",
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

  try {
    const forwardHeaders = new Headers({
      "X-RiseAfterNest-Role": role.name,
      "X-Original-Recipient": toAddress,
    });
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
