import { expect, it, describe } from "vitest";
import {
  createArtifact,
  validateMultipartUploadSession,
  isAbandonedSession,
  type MultipartUploadSession,
} from "./object-store.js";

describe("artifact storage", () => {
  it("creates bounded content-addressed artifacts", () =>
    expect(
      createArtifact({
        tenantId: "org-1",
        bytes: new TextEncoder().encode("{}"),
        mediaType: "application/json",
        retentionDays: 30,
        redactionVersion: "r1",
      }).key,
    ).toMatch(/^evidence\//));

  it("enforces media type and byte limits", () => {
    expect(() =>
      createArtifact({
        tenantId: "org-1",
        bytes: new TextEncoder().encode("{}"),
        mediaType: "",
        retentionDays: 30,
        redactionVersion: "r1",
      }),
    ).toThrow("storage limits");

    expect(() =>
      createArtifact({
        tenantId: "org-1",
        bytes: new Uint8Array(10_000_001),
        mediaType: "application/octet-stream",
        retentionDays: 30,
        redactionVersion: "r1",
      }),
    ).toThrow("storage limits");
  });

  it("calculates correct expiry based on retention days", () => {
    const now = new Date("2025-01-15T12:00:00Z");
    const artifact = createArtifact({
      tenantId: "org-1",
      bytes: new TextEncoder().encode("test"),
      mediaType: "text/plain",
      retentionDays: 30,
      redactionVersion: "r1",
      now,
    });

    const expectedExpiry = new Date("2025-02-14T12:00:00Z");
    expect(new Date(artifact.expiresAt)).toEqual(expectedExpiry);
  });
});

describe("multipart upload sessions", () => {
  it("validates required multipart upload session fields", () => {
    const validSession = {
      uploadId: "upload-123",
      key: "evidence/abc123",
      tenantId: "org-1",
      createdAt: new Date().toISOString(),
    };

    // Should not throw
    expect(() => validateMultipartUploadSession(validSession)).not.toThrow();
  });

  it("rejects sessions with missing or invalid fields", () => {
    expect(() =>
      validateMultipartUploadSession({
        uploadId: "",
        key: "evidence/abc123",
        tenantId: "org-1",
        createdAt: new Date().toISOString(),
      }),
    ).toThrow("Upload ID is required");

    expect(() =>
      validateMultipartUploadSession({
        uploadId: "upload-123",
        key: "",
        tenantId: "org-1",
        createdAt: new Date().toISOString(),
      }),
    ).toThrow("Object key is required");

    expect(() =>
      validateMultipartUploadSession({
        uploadId: "upload-123",
        key: "evidence/abc123",
        tenantId: "",
        createdAt: new Date().toISOString(),
      }),
    ).toThrow("Tenant ID is required");

    expect(() =>
      validateMultipartUploadSession({
        uploadId: "upload-123",
        key: "evidence/abc123",
        tenantId: "org-1",
        createdAt: "invalid-date",
      }),
    ).toThrow("Invalid creation timestamp");
  });

  it("identifies abandoned multipart upload sessions", () => {
    const now = new Date("2025-01-15T12:00:00Z");
    const oneHourMs = 60 * 60 * 1000;

    const recentSession: MultipartUploadSession = {
      uploadId: "upload-123",
      key: "evidence/abc123",
      tenantId: "org-1",
      createdAt: new Date(now.getTime() - 30 * 60 * 1000).toISOString(), // 30 minutes ago
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    };

    const abandonedSession: MultipartUploadSession = {
      uploadId: "upload-456",
      key: "evidence/def456",
      tenantId: "org-1",
      createdAt: new Date(now.getTime() - 2 * oneHourMs).toISOString(), // 2 hours ago
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    };

    expect(isAbandonedSession(recentSession, oneHourMs, now)).toBe(false);
    expect(isAbandonedSession(abandonedSession, oneHourMs, now)).toBe(true);
  });

  it("handles boundary conditions for abandoned session detection", () => {
    const now = new Date("2025-01-15T12:00:00Z");
    const abandonedAfterMs = 60 * 60 * 1000; // 1 hour

    // Exactly at the boundary
    const boundarySession: MultipartUploadSession = {
      uploadId: "upload-789",
      key: "evidence/ghi789",
      tenantId: "org-1",
      createdAt: new Date(now.getTime() - abandonedAfterMs).toISOString(),
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    };

    // Just before the boundary
    const justBeforeSession: MultipartUploadSession = {
      uploadId: "upload-012",
      key: "evidence/jkl012",
      tenantId: "org-1",
      createdAt: new Date(now.getTime() - abandonedAfterMs + 1000).toISOString(), // 1 ms before 1 hour
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    };

    expect(isAbandonedSession(boundarySession, abandonedAfterMs, now)).toBe(true);
    expect(isAbandonedSession(justBeforeSession, abandonedAfterMs, now)).toBe(
      false,
    );
  });
});
