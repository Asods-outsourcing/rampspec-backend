import { createHash, randomUUID, sign, verify, type KeyObject } from "node:crypto";

import { toUtcTimestamp } from "../../../domain/src/index.js";

const forbiddenKeys = new Set([
  "access_token",
  "address",
  "authorization",
  "client_secret",
  "date_of_birth",
  "dob",
  "email",
  "phone",
  "private_key",
  "password",
  "raw_body",
  "secret",
  "session_token",
]);

export type AuditActorType = "service_account" | "system" | "user";

export interface AuditEvent {
  readonly action: string;
  readonly actorId: string;
  readonly actorType: AuditActorType;
  readonly id: string;
  readonly metadata: Readonly<Record<string, boolean | number | string | null>>;
  readonly metadataHash: string;
  readonly occurredAt: string;
  readonly organizationId: string;
  readonly requestId: string;
  readonly targetId: string;
  readonly targetType: string;
  readonly traceId?: string;
}

export interface AuditEventInput {
  readonly action: string;
  readonly actorId: string;
  readonly actorType: AuditActorType;
  readonly metadata?: Readonly<
    Record<string, boolean | number | string | null>
  >;
  readonly now?: Date;
  readonly organizationId: string;
  readonly requestId: string;
  readonly targetId: string;
  readonly targetType: string;
  readonly traceId?: string;
}

export interface AuditEventFilter {
  readonly actorId?: string;
  readonly action?: string;
  readonly targetId?: string;
  readonly targetType?: string;
  readonly startTime?: Date;
  readonly endTime?: Date;
}

export interface PaginationOptions {
  readonly limit?: number;
  readonly cursor?: string;
}

export interface PaginatedAuditEvents {
  readonly events: readonly AuditEvent[];
  readonly nextCursor: string | null;
}

export interface AuditStore {
  append(event: AuditEvent): Promise<void>;
  list(organizationId: string): Promise<readonly AuditEvent[]>;
  listPaginated(
    organizationId: string,
    filter?: AuditEventFilter,
    pagination?: PaginationOptions,
  ): Promise<PaginatedAuditEvents>;
}

function canonicalMetadata(
  metadata: Readonly<Record<string, boolean | number | string | null>>,
): string {
  const ordered = Object.fromEntries(
    Object.entries(metadata).sort(([left], [right]) =>
      left.localeCompare(right, "en"),
    ),
  );
  return JSON.stringify(ordered);
}

function assertSafeMetadata(
  metadata: Readonly<Record<string, boolean | number | string | null>>,
): void {
  for (const [key, value] of Object.entries(metadata)) {
    if (
      forbiddenKeys.has(key.toLowerCase()) ||
      /token|secret|password|private.?key/iu.test(key)
    ) {
      throw new TypeError(`Audit metadata field ${key} is prohibited.`);
    }
    if (
      typeof value === "string" &&
      (value.length > 1024 || /^(?:bearer\s+|sk_|rsk_)/iu.test(value))
    ) {
      throw new TypeError(
        `Audit metadata value for ${key} is sensitive or oversized.`,
      );
    }
  }
}

function hashMetadata(
  metadata: Readonly<Record<string, boolean | number | string | null>>,
): string {
  return createHash("sha256")
    .update(canonicalMetadata(metadata), "utf8")
    .digest("hex");
}

export class AuditService {
  constructor(private readonly store: AuditStore) {}

  async record(input: AuditEventInput): Promise<AuditEvent> {
    if (!/^[a-z][a-z0-9.:-]+$/u.test(input.action))
      throw new TypeError("Invalid audit action.");
    if (!input.organizationId || !input.targetId || !input.requestId) {
      throw new TypeError(
        "Audit organization, target, and request IDs are required.",
      );
    }
    const metadata = Object.freeze({ ...(input.metadata ?? {}) });
    assertSafeMetadata(metadata);
    const event: AuditEvent = Object.freeze({
      id: `audit_${randomUUID()}`,
      action: input.action,
      actorId: input.actorId,
      actorType: input.actorType,
      metadata,
      metadataHash: hashMetadata(metadata),
      occurredAt: toUtcTimestamp(input.now ?? new Date()),
      organizationId: input.organizationId,
      requestId: input.requestId,
      targetId: input.targetId,
      targetType: input.targetType,
      ...(input.traceId === undefined ? {} : { traceId: input.traceId }),
    });
    await this.store.append(event);
    return event;
  }

  async list(organizationId: string): Promise<readonly AuditEvent[]> {
    return this.store.list(organizationId);
  }

  async listPaginated(
    organizationId: string,
    filter?: AuditEventFilter,
    pagination?: PaginationOptions,
  ): Promise<PaginatedAuditEvents> {
    validateFilter(filter);
    validatePagination(pagination);
    return this.store.listPaginated(organizationId, filter, pagination);
  }
}

function validateFilter(filter?: AuditEventFilter): void {
  if (!filter) return;
  if (filter.startTime && filter.endTime && filter.startTime > filter.endTime) {
    throw new RangeError("startTime must not be after endTime.");
  }
}

function validatePagination(pagination?: PaginationOptions): void {
  if (!pagination) return;
  if (pagination.limit !== undefined) {
    if (!Number.isInteger(pagination.limit)) {
      throw new TypeError("Pagination limit must be an integer.");
    }
    if (pagination.limit < 1 || pagination.limit > 1000) {
      throw new RangeError("Pagination limit must be between 1 and 1000.");
    }
  }
  if (pagination.cursor !== undefined && typeof pagination.cursor !== "string") {
    throw new TypeError("Pagination cursor must be a string.");
  }
}

function decodeCursor(cursor: string): {
  readonly occurredAt: string;
  readonly id: string;
} {
  try {
    const decoded = Buffer.from(cursor, "base64").toString("utf8");
    const [occurredAt, id] = decoded.split("|");
    if (!occurredAt || !id) throw new Error("Invalid cursor format");
    return { occurredAt, id };
  } catch {
    throw new SyntaxError("Invalid pagination cursor.");
  }
}

function encodeCursor(event: AuditEvent): string {
  return Buffer.from(`${event.occurredAt}|${event.id}`).toString("base64");
}

export class InMemoryAuditStore implements AuditStore {
  private readonly events: AuditEvent[] = [];

  append(event: AuditEvent): Promise<void> {
    this.events.push(event);
    return Promise.resolve();
  }

  list(organizationId: string): Promise<readonly AuditEvent[]> {
    return Promise.resolve(
      this.events.filter(
        ({ organizationId: candidate }) => candidate === organizationId,
      ),
    );
  }

  async listPaginated(
    organizationId: string,
    filter?: AuditEventFilter,
    pagination?: PaginationOptions,
  ): Promise<PaginatedAuditEvents> {
    const limit = pagination?.limit ?? 100;
    let candidates = this.events.filter(
      ({ organizationId: candidate }) => candidate === organizationId,
    );

    // Apply filters
    if (filter?.actorId) {
      candidates = candidates.filter((e) => e.actorId === filter.actorId);
    }
    if (filter?.action) {
      candidates = candidates.filter((e) => e.action === filter.action);
    }
    if (filter?.targetId) {
      candidates = candidates.filter((e) => e.targetId === filter.targetId);
    }
    if (filter?.targetType) {
      candidates = candidates.filter((e) => e.targetType === filter.targetType);
    }
    if (filter?.startTime) {
      const startUtc = toUtcTimestamp(filter.startTime);
      candidates = candidates.filter((e) => e.occurredAt >= startUtc);
    }
    if (filter?.endTime) {
      const endUtc = toUtcTimestamp(filter.endTime);
      candidates = candidates.filter((e) => e.occurredAt <= endUtc);
    }

    // Sort by occurred_at descending, then by id descending for stability
    candidates.sort((a, b) => {
      const timeComp = b.occurredAt.localeCompare(a.occurredAt);
      if (timeComp !== 0) return timeComp;
      return b.id.localeCompare(a.id);
    });

    // Find cursor position if provided
    let startIndex = 0;
    if (pagination?.cursor) {
      const { occurredAt, id } = decodeCursor(pagination.cursor);
      startIndex =
        candidates.findIndex(
          (e) =>
            e.occurredAt === occurredAt && e.id === id,
        ) + 1;
      if (startIndex === 0) {
        throw new Error("Cursor not found or stale.");
      }
    }

    // Slice page and determine next cursor
    const page = candidates.slice(startIndex, startIndex + limit + 1);
    const hasMore = page.length > limit;
    const events = page.slice(0, limit);
    const nextCursor =
      hasMore && events.length > 0 ? encodeCursor(events[events.length - 1]) : null;

    return { events, nextCursor };
  }
}

export function verifyMetadataHash(event: AuditEvent): boolean {
  return event.metadataHash === hashMetadata(event.metadata);
}

export interface AuditEventBundle {
  readonly events: readonly AuditEvent[];
  readonly exportedAt: string;
  readonly organizationId: string;
}

export interface SignedAuditEventBundle {
  readonly algorithm: "ed25519";
  readonly payload: string;
  readonly signature: string;
  readonly keyId?: string;
  readonly activationVersion?: number;
}

export interface AuditBundleSigningMetadata {
  readonly keyId?: string;
  readonly activationVersion?: number;
}

export function createAuditEventBundle(
  events: readonly AuditEvent[],
  organizationId: string,
  now?: Date,
): AuditEventBundle {
  if (!organizationId) {
    throw new TypeError("Organization ID is required for audit event bundle.");
  }

  // Verify all events belong to the organization
  for (const event of events) {
    if (event.organizationId !== organizationId) {
      throw new TypeError(
        `Audit event bundle cannot contain events from different organizations.`,
      );
    }
  }

  return Object.freeze({
    events: Object.freeze([...events]),
    exportedAt: toUtcTimestamp(now ?? new Date()),
    organizationId,
  });
}

export function signAuditEventBundle(
  bundle: AuditEventBundle,
  privateKey: KeyObject,
  metadata?: AuditBundleSigningMetadata,
): SignedAuditEventBundle {
  if (!bundle) {
    throw new TypeError("Audit event bundle is required for signing.");
  }

  const payload = JSON.stringify(bundle);
  const signature = sign(null, Buffer.from(payload), privateKey).toString(
    "base64url",
  );

  return Object.freeze({
    algorithm: "ed25519",
    ...(metadata?.keyId !== undefined ? { keyId: metadata.keyId } : {}),
    ...(metadata?.activationVersion !== undefined
      ? { activationVersion: metadata.activationVersion }
      : {}),
    payload,
    signature,
  });
}

export function verifyAuditEventBundle(
  signed: SignedAuditEventBundle,
  publicKey: KeyObject,
): boolean {
  if (signed.algorithm !== "ed25519") return false;

  return verify(
    null,
    Buffer.from(signed.payload),
    publicKey,
    Buffer.from(signed.signature, "base64url"),
  );
}

