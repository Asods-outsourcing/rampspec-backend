export interface MultipartAbortService {
  /**
   * Abort an active multipart upload session and clean up associated parts
   * Returns true if successful, false if upload not found (idempotent)
   */
  abort(uploadId: string, bucketKey: string): Promise<boolean>;

  /**
   * List all active multipart upload sessions that have been in progress
   * for longer than the specified duration
   */
  listAbandoned(
    abandonedAfterMs: number,
    limit?: number,
  ): Promise<
    Array<{ uploadId: string; bucketKey: string; createdAt: string }>
  >;

  /**
   * Abort all multipart uploads older than the specified duration
   * Returns count of successfully aborted uploads
   */
  abortAbandoned(abandonedAfterMs: number): Promise<number>;
}

export interface MultipartUploadRepository {
  /**
   * Record a new multipart upload session
   */
  createSession(input: {
    readonly uploadId: string;
    readonly organizationId: string;
    readonly objectKey: string;
    readonly expiresAt: string;
  }): Promise<void>;

  /**
   * Remove a multipart upload session record
   */
  deleteSession(uploadId: string, organizationId: string): Promise<boolean>;

  /**
   * Find a session by upload ID and organization
   */
  findSession(
    uploadId: string,
    organizationId: string,
  ): Promise<
    { uploadId: string; objectKey: string; createdAt: string } | undefined
  >;

  /**
   * Find all sessions for an organization created before a certain time
   */
  findAbandonedSessions(input: {
    readonly organizationId: string;
    readonly createdBefore: string;
    readonly limit?: number;
  }): Promise<
    Array<{ uploadId: string; objectKey: string; createdAt: string }>
  >;
}

export interface ObjectStoreAbortService {
  /**
   * Abort a multipart upload in the object store
   * Returns true if successful, false if upload not found (idempotent)
   */
  abortMultipartUpload(uploadId: string, bucketKey: string): Promise<boolean>;
}

/**
 * Compose a complete multipart abort service from repository and storage layers
 */
export function createMultipartAbortService(input: {
  readonly repository: MultipartUploadRepository;
  readonly objectStore: ObjectStoreAbortService;
  readonly organizationId: string;
}): MultipartAbortService {
  return {
    async abort(uploadId: string, bucketKey: string): Promise<boolean> {
      // Abort in object store first (idempotent)
      await input.objectStore.abortMultipartUpload(uploadId, bucketKey);

      // Clean up session record (idempotent)
      return input.repository.deleteSession(uploadId, input.organizationId);
    },

    async listAbandoned(
      abandonedAfterMs: number,
      limit?: number,
    ): Promise<
      Array<{ uploadId: string; bucketKey: string; createdAt: string }>
    > {
      const createdBefore = new Date(
        Date.now() - abandonedAfterMs,
      ).toISOString();
      return input.repository.findAbandonedSessions({
        organizationId: input.organizationId,
        createdBefore,
        limit: limit ?? 100,
      });
    },

    async abortAbandoned(abandonedAfterMs: number): Promise<number> {
      const abandoned = await this.listAbandoned(abandonedAfterMs);

      let count = 0;
      for (const session of abandoned) {
        try {
          const success = await this.abort(
            session.uploadId,
            session.bucketKey,
          );
          if (success) {
            count++;
          }
        } catch {
          // Continue with next session, log would happen at call site
          continue;
        }
      }

      return count;
    },
  };
}

/**
 * Validation and safety utilities
 */

export function validateAbortInput(uploadId: string, bucketKey: string): void {
  if (!uploadId?.trim()) {
    throw new Error("Upload ID is required.");
  }
  if (!bucketKey?.trim()) {
    throw new Error("Bucket key is required.");
  }
  if (!bucketKey.startsWith("evidence/")) {
    throw new Error("Invalid bucket key: must be under evidence/ prefix.");
  }
  if (uploadId.length > 1024) {
    throw new Error("Upload ID exceeds maximum length.");
  }
  if (bucketKey.length > 1024) {
    throw new Error("Bucket key exceeds maximum length.");
  }
}

export function validateAbandonedAfterMs(abandonedAfterMs: number): void {
  if (!Number.isFinite(abandonedAfterMs) || abandonedAfterMs <= 0) {
    throw new Error(
      "abandonedAfterMs must be a positive finite number (milliseconds).",
    );
  }
  // Reasonable bounds: at least 1 minute, at most 365 days
  const minMs = 60_000;
  const maxMs = 365 * 24 * 60 * 60 * 1000;
  if (abandonedAfterMs < minMs || abandonedAfterMs > maxMs) {
    throw new Error(
      `abandonedAfterMs must be between ${minMs}ms and ${maxMs}ms.`,
    );
  }
}
