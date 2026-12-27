import {
  isValidAliasLocalPart,
  isValidEmail,
  normalizeAliasLocalPart,
  normalizeEmail,
  parsePermissions,
  type AdminPermission,
  type D1DatabaseLike,
  type EmailLogRecord,
  type EmailLogStatus,
  type RoleRecord,
  type VerificationStatus,
} from "./admin-types.ts";

interface RoleRow {
  id: string;
  name: string;
  alias_local_part: string;
  target_email: string | null;
  cf_destination_id: string | null;
  verification_status: VerificationStatus;
  verification_error: string | null;
  verification_checked_at: string | null;
  forwarding_enabled: number;
  permissions_json: string;
  created_at: string;
  updated_at: string;
}

interface EmailLogRow {
  id: string;
  from_address: string;
  to_address: string;
  role_id: string | null;
  role_name: string | null;
  target_email: string | null;
  subject: string;
  status: EmailLogStatus;
  error_message: string | null;
  created_at: string;
}

function mapRoleRow(row: RoleRow): RoleRecord {
  return {
    id: row.id,
    name: row.name,
    aliasLocalPart: row.alias_local_part,
    targetEmail: row.target_email,
    cfDestinationId: row.cf_destination_id,
    verificationStatus: row.verification_status,
    verificationError: row.verification_error,
    verificationCheckedAt: row.verification_checked_at,
    forwardingEnabled: row.forwarding_enabled === 1,
    permissions: parsePermissions(row.permissions_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEmailLogRow(row: EmailLogRow): EmailLogRecord {
  return {
    id: row.id,
    fromAddress: row.from_address,
    toAddress: row.to_address,
    roleId: row.role_id,
    roleName: row.role_name,
    targetEmail: row.target_email,
    subject: row.subject,
    status: row.status,
    errorMessage: row.error_message,
    createdAt: row.created_at,
  };
}

export async function listRoles(db: D1DatabaseLike): Promise<RoleRecord[]> {
  const {results} = await db
    .prepare("SELECT * FROM roles ORDER BY name ASC")
    .all<RoleRow>();
  return results.map(mapRoleRow);
}

export async function getRoleById(db: D1DatabaseLike, id: string): Promise<RoleRecord | null> {
  const row = await db.prepare("SELECT * FROM roles WHERE id = ?").bind(id).first<RoleRow>();
  return row ? mapRoleRow(row) : null;
}

export async function getRoleByAlias(
  db: D1DatabaseLike,
  aliasLocalPart: string,
): Promise<RoleRecord | null> {
  const clean = aliasLocalPart.trim().toLowerCase();
  const row = await db
    .prepare("SELECT * FROM roles WHERE alias_local_part = ?")
    .bind(clean)
    .first<RoleRow>();
  return row ? mapRoleRow(row) : null;
}

export interface CreateRoleInput {
  name: string;
  aliasLocalPart: string;
  targetEmail?: string | null;
  forwardingEnabled?: boolean;
  permissions?: AdminPermission[];
  emailDomain?: string;
}

export async function createRole(db: D1DatabaseLike, input: CreateRoleInput): Promise<RoleRecord> {
  const name = input.name.trim();
  if (!name || name.length > 80) {
    throw new Error("Role name must be between 1 and 80 characters.");
  }
  const aliasLocalPart = normalizeAliasLocalPart(input.aliasLocalPart, input.emailDomain);
  if (!isValidAliasLocalPart(aliasLocalPart)) {
    throw new Error("Email alias must use lowercase letters, numbers, dots, hyphens, plus, or underscores.");
  }
  const rawEmail = input.targetEmail?.trim() ?? "";
  let targetEmail: string | null = null;
  if (rawEmail) {
    if (!isValidEmail(rawEmail)) {
      throw new Error("Target email address is not valid.");
    }
    targetEmail = normalizeEmail(rawEmail);
  }
  const permissions = parsePermissions(input.permissions ?? []);
  const forwardingEnabled = input.forwardingEnabled === false ? 0 : 1;
  const verificationStatus: VerificationStatus = targetEmail ? "pending" : "unassigned";
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  await db
    .prepare(
      `INSERT INTO roles (
        id, name, alias_local_part, target_email, cf_destination_id,
        verification_status, verification_error, verification_checked_at,
        forwarding_enabled, permissions_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      name,
      aliasLocalPart,
      targetEmail,
      verificationStatus,
      forwardingEnabled,
      JSON.stringify(permissions),
      now,
      now,
    )
    .run();

  const created = await getRoleById(db, id);
  if (!created) throw new Error("Failed to load newly created role.");
  return created;
}

export interface UpdateRoleInput {
  name?: string;
  aliasLocalPart?: string;
  targetEmail?: string | null;
  forwardingEnabled?: boolean;
  permissions?: AdminPermission[];
  emailDomain?: string;
}

export async function updateRole(
  db: D1DatabaseLike,
  id: string,
  patch: UpdateRoleInput,
): Promise<{role: RoleRecord; targetEmailChanged: boolean}> {
  const existing = await getRoleById(db, id);
  if (!existing) {
    throw new Error("Role not found.");
  }

  const name = patch.name !== undefined ? patch.name.trim() : existing.name;
  if (!name || name.length > 80) {
    throw new Error("Role name must be between 1 and 80 characters.");
  }

  const aliasLocalPart =
    patch.aliasLocalPart !== undefined
      ? normalizeAliasLocalPart(patch.aliasLocalPart, patch.emailDomain)
      : existing.aliasLocalPart;
  if (!isValidAliasLocalPart(aliasLocalPart)) {
    throw new Error("Email alias must use lowercase letters, numbers, dots, hyphens, plus, or underscores.");
  }

  let targetEmail = existing.targetEmail;
  if (patch.targetEmail !== undefined) {
    const raw = patch.targetEmail === null ? "" : patch.targetEmail.trim();
    if (!raw) {
      targetEmail = null;
    } else if (!isValidEmail(raw)) {
      throw new Error("Target email address is not valid.");
    } else {
      targetEmail = normalizeEmail(raw);
    }
  }

  const targetEmailChanged = targetEmail !== existing.targetEmail;
  const cfDestinationId = targetEmailChanged ? null : existing.cfDestinationId;
  const verificationStatus: VerificationStatus = !targetEmail
    ? "unassigned"
    : targetEmailChanged
      ? "pending"
      : existing.verificationStatus;
  const verificationError = targetEmailChanged || !targetEmail ? null : existing.verificationError;
  const verificationCheckedAt =
    targetEmailChanged || !targetEmail ? null : existing.verificationCheckedAt;

  const forwardingEnabled =
    patch.forwardingEnabled !== undefined ? patch.forwardingEnabled : existing.forwardingEnabled;
  const permissions =
    patch.permissions !== undefined ? parsePermissions(patch.permissions) : existing.permissions;
  const updatedAt = new Date().toISOString();

  await db
    .prepare(
      `UPDATE roles SET
        name = ?,
        alias_local_part = ?,
        target_email = ?,
        cf_destination_id = ?,
        verification_status = ?,
        verification_error = ?,
        verification_checked_at = ?,
        forwarding_enabled = ?,
        permissions_json = ?,
        updated_at = ?
      WHERE id = ?`,
    )
    .bind(
      name,
      aliasLocalPart,
      targetEmail,
      cfDestinationId,
      verificationStatus,
      verificationError,
      verificationCheckedAt,
      forwardingEnabled ? 1 : 0,
      JSON.stringify(permissions),
      updatedAt,
      id,
    )
    .run();

  const updated = await getRoleById(db, id);
  if (!updated) throw new Error("Failed to reload updated role.");
  return {role: updated, targetEmailChanged};
}

export async function updateRoleVerification(
  db: D1DatabaseLike,
  id: string,
  state: {
    cfDestinationId: string | null;
    verificationStatus: VerificationStatus;
    verificationError: string | null;
    checkedAt?: string;
  },
): Promise<RoleRecord | null> {
  const checkedAt = state.checkedAt ?? new Date().toISOString();
  await db
    .prepare(
      `UPDATE roles SET
        cf_destination_id = ?,
        verification_status = ?,
        verification_error = ?,
        verification_checked_at = ?,
        updated_at = ?
      WHERE id = ?`,
    )
    .bind(
      state.cfDestinationId,
      state.verificationStatus,
      state.verificationError,
      checkedAt,
      checkedAt,
      id,
    )
    .run();
  return getRoleById(db, id);
}

export async function deleteRole(db: D1DatabaseLike, id: string): Promise<boolean> {
  const result = await db.prepare("DELETE FROM roles WHERE id = ?").bind(id).run();
  return (result.meta?.changes ?? 0) > 0;
}

export interface InsertEmailLogInput {
  fromAddress: string;
  toAddress: string;
  roleId?: string | null;
  roleName?: string | null;
  targetEmail?: string | null;
  subject?: string;
  status: EmailLogStatus;
  errorMessage?: string | null;
}

export async function insertEmailLog(
  db: D1DatabaseLike,
  entry: InsertEmailLogInput,
): Promise<void> {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const subject = (entry.subject ?? "").slice(0, 240);
  const errorMessage = entry.errorMessage ? entry.errorMessage.slice(0, 400) : null;
  await db
    .prepare(
      `INSERT INTO email_logs (
        id, from_address, to_address, role_id, role_name, target_email,
        subject, status, error_message, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      entry.fromAddress,
      entry.toAddress,
      entry.roleId ?? null,
      entry.roleName ?? null,
      entry.targetEmail ?? null,
      subject,
      entry.status,
      errorMessage,
      createdAt,
    )
    .run();
}

export async function listEmailLogs(
  db: D1DatabaseLike,
  limit = 50,
): Promise<EmailLogRecord[]> {
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200);
  const {results} = await db
    .prepare("SELECT * FROM email_logs ORDER BY created_at DESC LIMIT ?")
    .bind(safeLimit)
    .all<EmailLogRow>();
  return results.map(mapEmailLogRow);
}
