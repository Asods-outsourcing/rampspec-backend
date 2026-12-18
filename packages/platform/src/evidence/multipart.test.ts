import { describe, expect, it, vi } from "vitest";
import {
  createMultipartAbortService,
  validateAbortInput,
  validateAbandonedAfterMs,
  type MultipartUploadRepository,
  type ObjectStoreAbortService,
} from "./multipart.js";

describe("multipart abort service", () => {
  it("aborts a multipart upload successfully", async () => {
    const mockRepository = {
      createSession: vi.fn(),
      deleteSession: vi.fn().mockResolvedValue(true),
      findSession: vi.fn(),
      findAbandonedSessions: vi.fn(),
    } satisfies MultipartUploadRepository;

    const mockObjectStore = {
      abortMultipartUpload: vi.fn().mockResolvedValue(true),
    } satisfies ObjectStoreAbortService;

    const service = createMultipartAbortService({
      repository: mockRepository,
      objectStore: mockObjectStore,
      organizationId: "org-1",
    });

    const result = await service.abort(
      "upload-123",
      "evidence/abc123def456",
    );

    expect(result).toBe(true);
    expect(mockObjectStore.abortMultipartUpload).toHaveBeenCalledWith(
      "upload-123",
      "evidence/abc123def456",
    );
    expect(mockRepository.deleteSession).toHaveBeenCalledWith(
      "upload-123",
      "org-1",
    );
  });

  it("handles abort idempotently when upload not found in object store", async () => {
    const mockRepository = {
      createSession: vi.fn(),
      deleteSession: vi.fn().mockResolvedValue(false), // Not found
      findSession: vi.fn(),
      findAbandonedSessions: vi.fn(),
    } satisfies MultipartUploadRepository;

    const mockObjectStore = {
      abortMultipartUpload: vi.fn().mockResolvedValue(false),
    } satisfies ObjectStoreAbortService;

    const service = createMultipartAbortService({
      repository: mockRepository,
      objectStore: mockObjectStore,
      organizationId: "org-1",
    });

    const result = await service.abort(
      "upload-123",
      "evidence/abc123def456",
    );

    expect(result).toBe(false);
    expect(mockObjectStore.abortMultipartUpload).toHaveBeenCalled();
    expect(mockRepository.deleteSession).toHaveBeenCalled();
  });

  it("lists abandoned multipart upload sessions", async () => {
    const now = new Date("2025-01-15T12:00:00Z");
    const oneHourMs = 60 * 60 * 1000;

    const abandonedSessions = [
      {
        uploadId: "upload-1",
        objectKey: "evidence/aaa",
        createdAt: new Date(now.getTime() - 2 * oneHourMs).toISOString(),
      },
      {
        uploadId: "upload-2",
        objectKey: "evidence/bbb",
        createdAt: new Date(now.getTime() - 3 * oneHourMs).toISOString(),
      },
    ];

    const mockRepository = {
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      findSession: vi.fn(),
      findAbandonedSessions: vi.fn().mockResolvedValue(abandonedSessions),
    } satisfies MultipartUploadRepository;

    const mockObjectStore = {
      abortMultipartUpload: vi.fn(),
    } satisfies ObjectStoreAbortService;

    const service = createMultipartAbortService({
      repository: mockRepository,
      objectStore: mockObjectStore,
      organizationId: "org-1",
    });

    const results = await service.listAbandoned(oneHourMs);

    expect(results).toEqual(
      abandonedSessions.map((s) => ({
        uploadId: s.uploadId,
        bucketKey: s.objectKey,
        createdAt: s.createdAt,
      })),
    );
    expect(mockRepository.findAbandonedSessions).toHaveBeenCalledWith({
      organizationId: "org-1",
      createdBefore: expect.any(String),
      limit: 100,
    });
  });

  it("supports custom limit when listing abandoned sessions", async () => {
    const mockRepository = {
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      findSession: vi.fn(),
      findAbandonedSessions: vi.fn().mockResolvedValue([]),
    } satisfies MultipartUploadRepository;

    const mockObjectStore = {
      abortMultipartUpload: vi.fn(),
    } satisfies ObjectStoreAbortService;

    const service = createMultipartAbortService({
      repository: mockRepository,
      objectStore: mockObjectStore,
      organizationId: "org-1",
    });

    await service.listAbandoned(60 * 60 * 1000, 50);

    expect(mockRepository.findAbandonedSessions).toHaveBeenCalledWith({
      organizationId: "org-1",
      createdBefore: expect.any(String),
      limit: 50,
    });
  });

  it("aborts all abandoned multipart uploads", async () => {
    const abandonedSessions = [
      { uploadId: "upload-1", bucketKey: "evidence/aaa", createdAt: "" },
      { uploadId: "upload-2", bucketKey: "evidence/bbb", createdAt: "" },
      { uploadId: "upload-3", bucketKey: "evidence/ccc", createdAt: "" },
    ];

    const mockRepository = {
      createSession: vi.fn(),
      deleteSession: vi
        .fn()
        .mockImplementation((uploadId) => Promise.resolve(uploadId !== "upload-2")),
      findSession: vi.fn(),
      findAbandonedSessions: vi.fn().mockResolvedValue(abandonedSessions),
    } satisfies MultipartUploadRepository;

    const mockObjectStore = {
      abortMultipartUpload: vi.fn().mockResolvedValue(true),
    } satisfies ObjectStoreAbortService;

    const service = createMultipartAbortService({
      repository: mockRepository,
      objectStore: mockObjectStore,
      organizationId: "org-1",
    });

    const count = await service.abortAbandoned(60 * 60 * 1000);

    expect(count).toBe(2); // upload-1 and upload-3 (upload-2 fails deletion)
    expect(mockObjectStore.abortMultipartUpload).toHaveBeenCalledTimes(3);
    expect(mockRepository.deleteSession).toHaveBeenCalledTimes(3);
  });

  it("continues on individual session abort errors", async () => {
    const abandonedSessions = [
      { uploadId: "upload-1", bucketKey: "evidence/aaa", createdAt: "" },
      { uploadId: "upload-2", bucketKey: "evidence/bbb", createdAt: "" },
    ];

    const mockRepository = {
      createSession: vi.fn(),
      deleteSession: vi.fn().mockRejectedValue(new Error("DB error")),
      findSession: vi.fn(),
      findAbandonedSessions: vi.fn().mockResolvedValue(abandonedSessions),
    } satisfies MultipartUploadRepository;

    const mockObjectStore = {
      abortMultipartUpload: vi.fn().mockResolvedValue(true),
    } satisfies ObjectStoreAbortService;

    const service = createMultipartAbortService({
      repository: mockRepository,
      objectStore: mockObjectStore,
      organizationId: "org-1",
    });

    const count = await service.abortAbandoned(60 * 60 * 1000);

    // Count is 0 because all deletes failed, but it should not throw
    expect(count).toBe(0);
    expect(mockObjectStore.abortMultipartUpload).toHaveBeenCalledTimes(2);
  });

  it("returns 0 when no abandoned sessions found", async () => {
    const mockRepository = {
      createSession: vi.fn(),
      deleteSession: vi.fn(),
      findSession: vi.fn(),
      findAbandonedSessions: vi.fn().mockResolvedValue([]),
    } satisfies MultipartUploadRepository;

    const mockObjectStore = {
      abortMultipartUpload: vi.fn(),
    } satisfies ObjectStoreAbortService;

    const service = createMultipartAbortService({
      repository: mockRepository,
      objectStore: mockObjectStore,
      organizationId: "org-1",
    });

    const count = await service.abortAbandoned(60 * 60 * 1000);

    expect(count).toBe(0);
    expect(mockObjectStore.abortMultipartUpload).not.toHaveBeenCalled();
  });
});

describe("multipart abort validation", () => {
  it("validates upload ID and bucket key", () => {
    expect(() => validateAbortInput("", "evidence/abc")).toThrow(
      "Upload ID is required",
    );

    expect(() => validateAbortInput("upload-123", "")).toThrow(
      "Bucket key is required",
    );

    expect(() => validateAbortInput("upload-123", "invalid/path")).toThrow(
      "must be under evidence/ prefix",
    );

    expect(() =>
      validateAbortInput("upload-123", `evidence/${`a`.repeat(1000)}`),
    ).toThrow("exceeds maximum length");

    expect(() =>
      validateAbortInput(`${"a".repeat(1024)}`, "evidence/abc"),
    ).toThrow("exceeds maximum length");
  });

  it("accepts valid abort inputs", () => {
    expect(() =>
      validateAbortInput("upload-123", "evidence/abc123def456"),
    ).not.toThrow();

    expect(() =>
      validateAbortInput("upload_456-789", "evidence/xyz"),
    ).not.toThrow();
  });

  it("validates abandonedAfterMs parameter", () => {
    expect(() => validateAbandonedAfterMs(0)).toThrow(
      "must be a positive finite number",
    );

    expect(() => validateAbandonedAfterMs(-1000)).toThrow(
      "must be a positive finite number",
    );

    expect(() => validateAbandonedAfterMs(Infinity)).toThrow(
      "must be a positive finite number",
    );

    expect(() => validateAbandonedAfterMs(30 * 1000)).toThrow(
      "must be between",
    ); // 30 seconds is too low

    expect(() => validateAbandonedAfterMs(400 * 24 * 60 * 60 * 1000)).toThrow(
      "must be between",
    ); // > 365 days is too high
  });

  it("accepts valid abandonedAfterMs values", () => {
    expect(() => validateAbandonedAfterMs(60 * 60 * 1000)).not.toThrow(); // 1 hour
    expect(() => validateAbandonedAfterMs(24 * 60 * 60 * 1000)).not.toThrow(); // 1 day
    expect(() =>
      validateAbandonedAfterMs(365 * 24 * 60 * 60 * 1000),
    ).not.toThrow(); // 365 days (max)
  });

  it("enforces boundary conditions for abandonedAfterMs", () => {
    const minMs = 60_000; // 1 minute
    const maxMs = 365 * 24 * 60 * 60 * 1000; // 365 days

    // Just below minimum
    expect(() => validateAbandonedAfterMs(minMs - 1)).toThrow("must be between");

    // At minimum
    expect(() => validateAbandonedAfterMs(minMs)).not.toThrow();

    // At maximum
    expect(() => validateAbandonedAfterMs(maxMs)).not.toThrow();

    // Just above maximum
    expect(() => validateAbandonedAfterMs(maxMs + 1)).toThrow("must be between");
  });
});
