import { createHash } from "node:crypto";

export type StoredArtifact = {
  readonly key: string;
  readonly contentHash: string;
  readonly mediaType: string;
  readonly bytes: number;
  readonly tenantId: string;
  readonly expiresAt: string;
  readonly redactionVersion: string;
};

export type MultipartUploadSession = {
  readonly uploadId: string;
  readonly key: string;
  readonly tenantId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
};

export type AbortMultipartUploadResult = {
  readonly success: boolean;
  readonly uploadId: string;
  readonly key: string;
  readonly error?: string;
};

export function createArtifact(input: {
  readonly tenantId: string;
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly retentionDays: number;
  readonly redactionVersion: string;
  readonly now?: Date;
}): StoredArtifact {
  if (!input.mediaType || input.bytes.byteLength > 10_000_000) {
    throw new Error("Artifact violates storage limits.");
  }

  const hash = createHash("sha256").update(input.bytes).digest("hex");
  const now = input.now ?? new Date();
  const expiry = new Date(now.getTime() + input.retentionDays * 86_400_000);

  return {
    key: `evidence/${hash}`,
    contentHash: hash,
    mediaType: input.mediaType,
    bytes: input.bytes.byteLength,
    tenantId: input.tenantId,
    expiresAt: expiry.toISOString(),
    redactionVersion: input.redactionVersion,
  };
}

export function validateMultipartUploadSession(input: {
  readonly uploadId: string;
  readonly key: string;
  readonly tenantId: string;
  readonly createdAt: string;
}): void {
  if (!input.uploadId?.trim()) {
    throw new Error("Upload ID is required.");
  }
  if (!input.key?.trim()) {
    throw new Error("Object key is required.");
  }
  if (!input.tenantId?.trim()) {
    throw new Error("Tenant ID is required.");
  }
  if (!input.createdAt?.trim()) {
    throw new Error("Creation timestamp is required.");
  }
  try {
    new Date(input.createdAt);
  } catch {
    throw new Error("Invalid creation timestamp.");
  }
}

export function isAbandonedSession(
  session: MultipartUploadSession,
  abandonedAfterMs: number,
  now: Date = new Date(),
): boolean {
  const createdAt = new Date(session.createdAt);
  const ageMs = now.getTime() - createdAt.getTime();
  return ageMs > abandonedAfterMs;
}
