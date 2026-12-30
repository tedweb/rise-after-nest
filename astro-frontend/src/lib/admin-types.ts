export const ADMIN_PERMISSIONS = [
  "email_roles",
  "posts",
  "inbox",
  "subscribers",
  "media",
  "site_ops",
] as const;

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

export const PERMISSION_LABELS: Record<AdminPermission, {label: string; description: string}> = {
  email_roles: {
    label: "Email Roles",
    description: "Manage roles, @riseafternest.com aliases, verification, and inbound email logs.",
  },
  posts: {
    label: "Site Explorer",
    description: "Visualize the site map, hide or restore any page, and create, edit, or delete Markdown posts.",
  },
  inbox: {
    label: "Inbox",
    description: "View, triage, and delete visitor contact form submissions.",
  },
  subscribers: {
    label: "Subscribers",
    description: "Manage newsletter signups and CSV exports (Phase 2).",
  },
  media: {
    label: "Media",
    description: "Upload and manage public photos in Cloudflare R2 (Phase 2).",
  },
  site_ops: {
    label: "Site Ops",
    description: "Toggle site banners, flags, and trigger rebuilds (Phase 2).",
  },
};

export type VerificationStatus = "unassigned" | "pending" | "verified" | "error";

export type EmailLogStatus =
  | "forwarded"
  | "rejected_unmapped"
  | "rejected_unassigned"
  | "rejected_unverified"
  | "rejected_disabled"
  | "error";

export interface D1Meta {
  changes?: number;
  last_row_id?: number;
}

export interface D1Result<T = unknown> {
  results: T[];
  success: boolean;
  meta?: D1Meta;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface AssetsBindingLike {
  fetch(input: Request | URL | string, init?: RequestInit): Promise<Response>;
}

export interface EmailAddressLike {
  email: string;
  name: string;
}

export interface EmailAttachmentLike {
  content: string | ArrayBuffer | ArrayBufferView;
  filename: string;
  type: string;
  disposition: "attachment" | "inline";
  contentId?: string;
}

export interface EmailMessageBuilderLike {
  to?: string | EmailAddressLike | Array<string | EmailAddressLike>;
  cc?: string | EmailAddressLike | Array<string | EmailAddressLike>;
  bcc?: string | EmailAddressLike | Array<string | EmailAddressLike>;
  from: string | EmailAddressLike;
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string | EmailAddressLike;
  attachments?: EmailAttachmentLike[];
  headers?: Record<string, string>;
}

export interface SendEmailBindingLike {
  send(message: EmailMessageBuilderLike): Promise<{messageId?: string}>;
}

export interface ForwardableEmailMessageLike {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw?: ReadableStream<Uint8Array>;
  readonly rawSize?: number;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<void>;
}

export interface WorkerEnv {
  DB?: D1DatabaseLike;
  ASSETS?: AssetsBindingLike;
  EMAIL?: SendEmailBindingLike;
  EMAIL_DOMAIN?: string;
  ADMIN_BOOTSTRAP_EMAILS?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  CF_ACCOUNT_ID?: string;
  CF_API_TOKEN?: string;
  DEV_ADMIN_EMAIL?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_BRANCH?: string;
  SANITY_STUDIO_URL?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_HOSTNAMES?: string;
}

export interface RoleRecord {
  id: string;
  name: string;
  aliasLocalPart: string;
  targetEmail: string | null;
  cfDestinationId: string | null;
  verificationStatus: VerificationStatus;
  verificationError: string | null;
  verificationCheckedAt: string | null;
  forwardingEnabled: boolean;
  permissions: AdminPermission[];
  createdAt: string;
  updatedAt: string;
}

export interface EmailLogRecord {
  id: string;
  fromAddress: string;
  toAddress: string;
  roleId: string | null;
  roleName: string | null;
  targetEmail: string | null;
  subject: string;
  status: EmailLogStatus;
  errorMessage: string | null;
  createdAt: string;
}

export interface HiddenPostRecord {
  slug: string;
  reason: string | null;
  hiddenBy: string;
  hiddenAt: string;
}

export interface HiddenRouteRecord {
  path: string;
  reason: string | null;
  hiddenBy: string;
  hiddenAt: string;
}

export const CONTACT_STATUSES = ["new", "read", "archived"] as const;
export type ContactSubmissionStatus = (typeof CONTACT_STATUSES)[number];

export interface ContactSubmissionRecord {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  status: ContactSubmissionStatus;
  notifiedTo: string | null;
  notificationError: string | null;
  ipHash: string | null;
  userAgent: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContactSubmissionCounts {
  total: number;
  newCount: number;
  readCount: number;
  archivedCount: number;
}

export type SiteNodeSource = "astro" | "sanity" | "markdown" | "orphan" | "folder";

export interface SiteNode {
  path: string;
  name: string;
  title: string;
  kind: "folder" | "page";
  source: SiteNodeSource;
  sourceRef?: string;
  excerpt?: string;
  publishedAt?: string;
  slug?: string;
  hidden: boolean;
  hiddenReason?: string | null;
  hiddenBy?: string | null;
  hiddenAt?: string | null;
  protected?: boolean;
  editable: boolean;
  deletable: boolean;
  deploying?: boolean;
  children?: SiteNode[];
}

export interface AdminIdentity {
  email: string;
  authMode: "cloudflare-access" | "dev";
}

export interface AdminUser extends AdminIdentity {
  isBootstrap: boolean;
  roles: Array<{id: string; name: string; aliasLocalPart: string; permissions: AdminPermission[]}>;
  permissions: AdminPermission[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALIAS_RE = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;
const VALID_PERMISSIONS = new Set<string>(ADMIN_PERMISSIONS);

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidEmail(value: string): boolean {
  const normalized = normalizeEmail(value);
  return normalized.length > 3 && normalized.length <= 254 && EMAIL_RE.test(normalized);
}

export function normalizeAliasLocalPart(value: string, emailDomain = "riseafternest.com"): string {
  let clean = value.trim().toLowerCase();
  const suffix = `@${emailDomain.trim().toLowerCase()}`;
  if (clean.endsWith(suffix)) {
    clean = clean.slice(0, -suffix.length);
  }
  return clean;
}

export function isValidAliasLocalPart(value: string): boolean {
  return ALIAS_RE.test(value);
}

export function parsePermissions(input: unknown): AdminPermission[] {
  let raw: unknown[] = [];
  if (Array.isArray(input)) {
    raw = input;
  } else if (typeof input === "string") {
    try {
      const parsed: unknown = JSON.parse(input);
      if (Array.isArray(parsed)) raw = parsed;
    } catch {
      return [];
    }
  }
  const seen = new Set<AdminPermission>();
  for (const item of raw) {
    if (typeof item === "string" && VALID_PERMISSIONS.has(item)) {
      seen.add(item as AdminPermission);
    }
  }
  return [...seen];
}

export function formatAliasAddress(aliasLocalPart: string, emailDomain = "riseafternest.com"): string {
  return `${aliasLocalPart}@${emailDomain}`;
}

export function parseBootstrapEmails(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  const set = new Set<string>();
  for (const part of raw.split(",")) {
    const email = normalizeEmail(part);
    if (email) set.add(email);
  }
  return set;
}
