import {
  CONTACT_STATUSES,
  isValidEmail,
  normalizeEmail,
  type ContactSubmissionCounts,
  type ContactSubmissionRecord,
  type ContactSubmissionStatus,
  type D1DatabaseLike,
} from "./admin-types.ts";

interface ContactSubmissionRow {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  status: ContactSubmissionStatus;
  notified_to: string | null;
  notification_error: string | null;
  ip_hash: string | null;
  user_agent: string | null;
  created_at: string;
  updated_at: string;
}

interface StatusCountRow {
  status: ContactSubmissionStatus;
  cnt: number;
}

const VALID_STATUSES = new Set<string>(CONTACT_STATUSES);

function mapRow(row: ContactSubmissionRow): ContactSubmissionRecord {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    subject: row.subject,
    message: row.message,
    status: row.status,
    notifiedTo: row.notified_to,
    notificationError: row.notification_error,
    ipHash: row.ip_hash,
    userAgent: row.user_agent,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function isContactStatus(value: unknown): value is ContactSubmissionStatus {
  return typeof value === "string" && VALID_STATUSES.has(value);
}

export interface ValidatedContactInput {
  name: string;
  email: string;
  subject: string;
  message: string;
}

export function validateContactInput(input: {
  name?: unknown;
  email?: unknown;
  subject?: unknown;
  message?: unknown;
}): ValidatedContactInput {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 1 || name.length > 120) {
    throw new Error("Name must be between 1 and 120 characters.");
  }

  const rawEmail = typeof input.email === "string" ? input.email.trim() : "";
  if (!rawEmail || !isValidEmail(rawEmail)) {
    throw new Error("Email address is not valid.");
  }
  const email = normalizeEmail(rawEmail);

  const subject = typeof input.subject === "string" ? input.subject.trim() : "";
  if (subject.length > 180) {
    throw new Error("Subject must be between 0 and 180 characters.");
  }

  const message = typeof input.message === "string" ? input.message.trim() : "";
  if (message.length < 1 || message.length > 5000) {
    throw new Error("Message must be between 1 and 5000 characters.");
  }

  return {name, email, subject, message};
}

export interface CreateContactSubmissionInput {
  name: string;
  email: string;
  subject: string;
  message: string;
  ipHash?: string | null;
  userAgent?: string | null;
}

export async function createContactSubmission(
  db: D1DatabaseLike,
  input: CreateContactSubmissionInput,
): Promise<ContactSubmissionRecord> {
  const validated = validateContactInput(input);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const ipHash = input.ipHash ? input.ipHash.trim().slice(0, 64) : null;
  const userAgent = input.userAgent ? input.userAgent.trim().slice(0, 250) : null;

  await db
    .prepare(
      `INSERT INTO contact_submissions (
        id, name, email, subject, message, status,
        notified_to, notification_error, ip_hash, user_agent,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'new', NULL, NULL, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      validated.name,
      validated.email,
      validated.subject,
      validated.message,
      ipHash,
      userAgent,
      now,
      now,
    )
    .run();

  return {
    id,
    name: validated.name,
    email: validated.email,
    subject: validated.subject,
    message: validated.message,
    status: "new",
    notifiedTo: null,
    notificationError: null,
    ipHash,
    userAgent,
    createdAt: now,
    updatedAt: now,
  };
}

export async function listContactSubmissions(
  db: D1DatabaseLike,
  options: {status?: ContactSubmissionStatus; limit?: number} = {},
): Promise<ContactSubmissionRecord[]> {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 100), 1), 250);
  if (options.status) {
    const {results} = await db
      .prepare(
        "SELECT * FROM contact_submissions WHERE status = ? ORDER BY created_at DESC LIMIT ?",
      )
      .bind(options.status, limit)
      .all<ContactSubmissionRow>();
    return results.map(mapRow);
  }
  const {results} = await db
    .prepare("SELECT * FROM contact_submissions ORDER BY created_at DESC LIMIT ?")
    .bind(limit)
    .all<ContactSubmissionRow>();
  return results.map(mapRow);
}

export async function getContactSubmissionById(
  db: D1DatabaseLike,
  id: string,
): Promise<ContactSubmissionRecord | null> {
  const row = await db
    .prepare("SELECT * FROM contact_submissions WHERE id = ?")
    .bind(id)
    .first<ContactSubmissionRow>();
  return row ? mapRow(row) : null;
}

export async function updateContactSubmissionStatus(
  db: D1DatabaseLike,
  id: string,
  status: ContactSubmissionStatus,
): Promise<ContactSubmissionRecord | null> {
  if (!isContactStatus(status)) {
    throw new Error("Status is not valid.");
  }
  const now = new Date().toISOString();
  const result = await db
    .prepare("UPDATE contact_submissions SET status = ?, updated_at = ? WHERE id = ?")
    .bind(status, now, id)
    .run();
  if ((result.meta?.changes ?? 0) === 0) {
    return null;
  }
  return getContactSubmissionById(db, id);
}

export async function updateContactNotificationResult(
  db: D1DatabaseLike,
  id: string,
  result: {notifiedTo: string | null; notificationError: string | null},
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      "UPDATE contact_submissions SET notified_to = ?, notification_error = ?, updated_at = ? WHERE id = ?",
    )
    .bind(
      result.notifiedTo,
      result.notificationError ? result.notificationError.slice(0, 500) : null,
      now,
      id,
    )
    .run();
}

export async function deleteContactSubmission(
  db: D1DatabaseLike,
  id: string,
): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM contact_submissions WHERE id = ?")
    .bind(id)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function getContactSubmissionCounts(
  db: D1DatabaseLike,
): Promise<ContactSubmissionCounts> {
  const {results} = await db
    .prepare("SELECT status, COUNT(*) AS cnt FROM contact_submissions GROUP BY status")
    .all<StatusCountRow>();

  let newCount = 0;
  let readCount = 0;
  let archivedCount = 0;

  for (const row of results) {
    const count = Number(row.cnt ?? 0);
    if (row.status === "new") newCount = count;
    else if (row.status === "read") readCount = count;
    else if (row.status === "archived") archivedCount = count;
  }

  return {
    total: newCount + readCount + archivedCount,
    newCount,
    readCount,
    archivedCount,
  };
}
