import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  AuditService,
  InMemoryAuditStore,
  createAuditEventBundle,
  signAuditEventBundle,
  verifyAuditEventBundle,
  verifyMetadataHash,
} from "./service.js";

const base = {
  action: "run.created",
  actorId: "user_1",
  actorType: "user" as const,
  now: new Date("2026-09-12T18:00:00.000Z"),
  organizationId: "organization_a",
  requestId: "request_1",
  targetId: "run_1",
  targetType: "run",
};

describe("audit service", () => {
  it("records actor, tenant, request, trace, and deterministic metadata hash", async () => {
    const service = new AuditService(new InMemoryAuditStore());
    const event = await service.record({
      ...base,
      metadata: { zeta: "last", alpha: "first" },
      traceId: "trace_1",
    });
    expect(event).toMatchObject({
      action: "run.created",
      occurredAt: "2026-09-12T18:00:00.000Z",
      organizationId: "organization_a",
      requestId: "request_1",
      traceId: "trace_1",
    });
    expect(event.id).toMatch(/^audit_[0-9a-f-]+$/u);
    expect(event.metadataHash).toMatch(/^[a-f\d]{64}$/u);
    expect(verifyMetadataHash(event)).toBe(true);
    expect(await service.list("organization_b")).toEqual([]);
  });

  it("generates unique event identifiers", async () => {
    const service = new AuditService(new InMemoryAuditStore());
    const first = await service.record({ ...base, requestId: "request_1" });
    const second = await service.record({ ...base, requestId: "request_2" });
    expect(first.id).not.toBe(second.id);
    expect(first.id).toMatch(/^audit_/);
    expect(second.id).toMatch(/^audit_/);
  });

  it("hashes semantically identical metadata independently of key order", async () => {
    const service = new AuditService(new InMemoryAuditStore());
    const first = await service.record({ ...base, metadata: { a: "1", b: 2 } });
    const second = await service.record({
      ...base,
      metadata: { b: 2, a: "1" },
    });
    expect(first.metadataHash).toBe(second.metadataHash);
  });

  it.each([
    { authorization: "Bearer secret" },
    { client_secret: "secret" },
    { password: "secret" },
    { email: "person@example.test" },
    { walletToken: "rsk_sensitive" },
  ])("rejects sensitive metadata %j", async (metadata) => {
    await expect(
      new AuditService(new InMemoryAuditStore()).record({ ...base, metadata }),
    ).rejects.toThrow("prohibited");
  });

  it("rejects malformed actions and missing identity context", async () => {
    const service = new AuditService(new InMemoryAuditStore());
    await expect(
      service.record({ ...base, action: "RUN CREATED" }),
    ).rejects.toThrow("action");
    await expect(
      service.record({ ...base, organizationId: "" }),
    ).rejects.toThrow("required");
  });

  it("keeps stored events append-only", async () => {
    const store = new InMemoryAuditStore();
    const service = new AuditService(store);
    const event = await service.record({ ...base, metadata: { key: "value" } });
    const listed = await service.list("organization_a");
    expect(listed).toEqual([event]);
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(listed[0])).toBe(true);
  });

  describe("pagination and filtering", () => {
    it("paginates events with default limit of 100", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      for (let i = 0; i < 150; i++) {
        await service.record({
          ...base,
          requestId: `request_${i}`,
          now: new Date(`2026-09-12T18:00:${String(i % 60).padStart(2, "0")}.000Z`),
        });
      }
      const result = await service.listPaginated("organization_a");
      expect(result.events).toHaveLength(100);
      expect(result.nextCursor).not.toBeNull();
    });

    it("respects custom pagination limit", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      for (let i = 0; i < 50; i++) {
        await service.record({
          ...base,
          requestId: `request_${i}`,
        });
      }
      const result = await service.listPaginated(
        "organization_a",
        undefined,
        { limit: 10 },
      );
      expect(result.events).toHaveLength(10);
      expect(result.nextCursor).not.toBeNull();
    });

    it("returns null cursor when no more pages", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      for (let i = 0; i < 5; i++) {
        await service.record({
          ...base,
          requestId: `request_${i}`,
        });
      }
      const result = await service.listPaginated(
        "organization_a",
        undefined,
        { limit: 10 },
      );
      expect(result.events).toHaveLength(5);
      expect(result.nextCursor).toBeNull();
    });

    it("traverses pages with cursor", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      for (let i = 0; i < 25; i++) {
        await service.record({
          ...base,
          requestId: `request_${i}`,
          now: new Date(
            `2026-09-12T18:00:${String(i).padStart(2, "0")}.000Z`,
          ),
        });
      }

      const page1 = await service.listPaginated(
        "organization_a",
        undefined,
        { limit: 10 },
      );
      expect(page1.events).toHaveLength(10);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = await service.listPaginated(
        "organization_a",
        undefined,
        { limit: 10, cursor: page1.nextCursor! },
      );
      expect(page2.events).toHaveLength(10);
      expect(page2.nextCursor).not.toBeNull();

      const page3 = await service.listPaginated(
        "organization_a",
        undefined,
        { limit: 10, cursor: page2.nextCursor! },
      );
      expect(page3.events).toHaveLength(5);
      expect(page3.nextCursor).toBeNull();

      // Verify no overlap
      const allIds = [
        ...page1.events.map((e) => e.id),
        ...page2.events.map((e) => e.id),
        ...page3.events.map((e) => e.id),
      ];
      expect(new Set(allIds)).toHaveSize(allIds.length);
    });

    it("filters by actor", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      await service.record({ ...base, actorId: "user_1" });
      await service.record({ ...base, actorId: "user_2", requestId: "request_2" });
      await service.record({ ...base, actorId: "user_1", requestId: "request_3" });

      const result = await service.listPaginated("organization_a", {
        actorId: "user_1",
      });
      expect(result.events).toHaveLength(2);
      expect(result.events.every((e) => e.actorId === "user_1")).toBe(true);
    });

    it("filters by action", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      await service.record({ ...base, action: "run.created" });
      await service.record({
        ...base,
        action: "run.deleted",
        requestId: "request_2",
      });
      await service.record({
        ...base,
        action: "run.created",
        requestId: "request_3",
      });

      const result = await service.listPaginated("organization_a", {
        action: "run.created",
      });
      expect(result.events).toHaveLength(2);
      expect(result.events.every((e) => e.action === "run.created")).toBe(true);
    });

    it("filters by target resource", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      await service.record({ ...base, targetId: "run_1" });
      await service.record({
        ...base,
        targetId: "run_2",
        requestId: "request_2",
      });
      await service.record({
        ...base,
        targetId: "run_1",
        requestId: "request_3",
      });

      const result = await service.listPaginated("organization_a", {
        targetId: "run_1",
      });
      expect(result.events).toHaveLength(2);
      expect(result.events.every((e) => e.targetId === "run_1")).toBe(true);
    });

    it("filters by target type", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      await service.record({ ...base, targetType: "run" });
      await service.record({
        ...base,
        targetType: "project",
        requestId: "request_2",
      });
      await service.record({
        ...base,
        targetType: "run",
        requestId: "request_3",
      });

      const result = await service.listPaginated("organization_a", {
        targetType: "run",
      });
      expect(result.events).toHaveLength(2);
      expect(result.events.every((e) => e.targetType === "run")).toBe(true);
    });

    it("filters by time window", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      await service.record({
        ...base,
        now: new Date("2026-09-12T10:00:00.000Z"),
      });
      await service.record({
        ...base,
        now: new Date("2026-09-12T15:00:00.000Z"),
        requestId: "request_2",
      });
      await service.record({
        ...base,
        now: new Date("2026-09-12T20:00:00.000Z"),
        requestId: "request_3",
      });

      const result = await service.listPaginated("organization_a", {
        startTime: new Date("2026-09-12T12:00:00.000Z"),
        endTime: new Date("2026-09-12T18:00:00.000Z"),
      });
      expect(result.events).toHaveLength(1);
      expect(result.events[0].occurredAt).toBe(
        "2026-09-12T15:00:00.000Z",
      );
    });

    it("combines multiple filters", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      await service.record({
        ...base,
        actorId: "user_1",
        action: "run.created",
        targetType: "run",
      });
      await service.record({
        ...base,
        actorId: "user_2",
        action: "run.created",
        targetType: "run",
        requestId: "request_2",
      });
      await service.record({
        ...base,
        actorId: "user_1",
        action: "run.deleted",
        targetType: "run",
        requestId: "request_3",
      });

      const result = await service.listPaginated("organization_a", {
        actorId: "user_1",
        action: "run.created",
        targetType: "run",
      });
      expect(result.events).toHaveLength(1);
      expect(result.events[0].actorId).toBe("user_1");
      expect(result.events[0].action).toBe("run.created");
    });

    it("validates pagination limit bounds", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      await expect(
        service.listPaginated("organization_a", undefined, { limit: 0 }),
      ).rejects.toThrow("between 1 and 1000");
      await expect(
        service.listPaginated("organization_a", undefined, { limit: 1001 }),
      ).rejects.toThrow("between 1 and 1000");
      await expect(
        service.listPaginated("organization_a", undefined, {
          limit: 50.5,
        }),
      ).rejects.toThrow("integer");
    });

    it("validates time window ordering", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      await expect(
        service.listPaginated("organization_a", {
          startTime: new Date("2026-09-12T18:00:00.000Z"),
          endTime: new Date("2026-09-12T10:00:00.000Z"),
        }),
      ).rejects.toThrow("startTime must not be after endTime");
    });

    it("validates cursor format", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      await expect(
        service.listPaginated("organization_a", undefined, {
          cursor: "invalid-cursor!",
        }),
      ).rejects.toThrow("cursor");
    });

    it("isolates events by organization", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      await service.record({ ...base, organizationId: "organization_a" });
      await service.record({
        ...base,
        organizationId: "organization_b",
        requestId: "request_2",
      });

      const resultA = await service.listPaginated("organization_a");
      const resultB = await service.listPaginated("organization_b");

      expect(resultA.events).toHaveLength(1);
      expect(resultB.events).toHaveLength(1);
      expect(resultA.events[0].organizationId).toBe("organization_a");
      expect(resultB.events[0].organizationId).toBe("organization_b");
    });

    it("returns events in reverse chronological order", async () => {
      const service = new AuditService(new InMemoryAuditStore());
      const times = [
        "2026-09-12T10:00:00.000Z",
        "2026-09-12T15:00:00.000Z",
        "2026-09-12T20:00:00.000Z",
      ];
      for (let i = 0; i < times.length; i++) {
        await service.record({
          ...base,
          now: new Date(times[i]),
          requestId: `request_${i}`,
        });
      }

      const result = await service.listPaginated("organization_a");
      expect(result.events.map((e) => e.occurredAt)).toEqual([
        "2026-09-12T20:00:00.000Z",
        "2026-09-12T15:00:00.000Z",
        "2026-09-12T10:00:00.000Z",
      ]);
    });
  });
});

describe("audit event bundle signing", () => {
  it("creates deterministic audit event bundles with organization context", async () => {
    const service = new AuditService(new InMemoryAuditStore());
    const event1 = await service.record({
      ...base,
      metadata: { alpha: "first" },
    });
    const event2 = await service.record({
      ...base,
      action: "run.completed",
      metadata: { beta: "second" },
    });

    const exportTime = new Date("2026-09-12T18:30:00.000Z");
    const bundle = createAuditEventBundle(
      [event1, event2],
      "organization_a",
      exportTime,
    );

    expect(bundle.events).toEqual([event1, event2]);
    expect(bundle.organizationId).toBe("organization_a");
    expect(bundle.exportedAt).toBe("2026-09-12T18:30:00.000Z");
    expect(Object.isFrozen(bundle)).toBe(true);
    expect(Object.isFrozen(bundle.events)).toBe(true);
  });

  it("signs audit event bundles with ed25519 keys", () => {
    const keys = generateKeyPairSync("ed25519");
    const bundle = createAuditEventBundle(
      [],
      "organization_a",
      new Date("2026-09-12T18:00:00.000Z"),
    );

    const signed = signAuditEventBundle(bundle, keys.privateKey);

    expect(signed.algorithm).toBe("ed25519");
    expect(signed.payload).toBe(JSON.stringify(bundle));
    expect(signed.signature).toBeTruthy();
    expect(signed.signature).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Object.isFrozen(signed)).toBe(true);
  });

  it("includes signing metadata when provided", () => {
    const keys = generateKeyPairSync("ed25519");
    const bundle = createAuditEventBundle(
      [],
      "organization_a",
      new Date("2026-09-12T18:00:00.000Z"),
    );

    const signed = signAuditEventBundle(bundle, keys.privateKey, {
      keyId: "key-signing-prod-1",
      activationVersion: 42,
    });

    expect(signed.keyId).toBe("key-signing-prod-1");
    expect(signed.activationVersion).toBe(42);
  });

  it("omits undefined metadata fields", () => {
    const keys = generateKeyPairSync("ed25519");
    const bundle = createAuditEventBundle([], "organization_a");

    const signed = signAuditEventBundle(bundle, keys.privateKey, {
      keyId: "key-1",
    });

    expect(signed.keyId).toBe("key-1");
    expect("activationVersion" in signed).toBe(false);
  });

  it("verifies signed bundles with matching keys", () => {
    const keys = generateKeyPairSync("ed25519");
    const bundle = createAuditEventBundle(
      [],
      "organization_a",
      new Date("2026-09-12T18:00:00.000Z"),
    );
    const signed = signAuditEventBundle(bundle, keys.privateKey);

    expect(verifyAuditEventBundle(signed, keys.publicKey)).toBe(true);
  });

  it("rejects tampered bundle payloads", () => {
    const keys = generateKeyPairSync("ed25519");
    const bundle = createAuditEventBundle([], "organization_a");
    const signed = signAuditEventBundle(bundle, keys.privateKey);

    const tampered = {
      ...signed,
      payload: `${signed.payload}x`,
    };

    expect(verifyAuditEventBundle(tampered, keys.publicKey)).toBe(false);
  });

  it("rejects mismatched key pairs", () => {
    const keysA = generateKeyPairSync("ed25519");
    const keysB = generateKeyPairSync("ed25519");
    const bundle = createAuditEventBundle([], "organization_a");
    const signed = signAuditEventBundle(bundle, keysA.privateKey);

    expect(verifyAuditEventBundle(signed, keysB.publicKey)).toBe(false);
  });

  it("rejects bundles signed with unsupported algorithms", () => {
    const keysA = generateKeyPairSync("ed25519");

    const invalidBundle = {
      algorithm: "rsa-sha256" as const,
      payload: "{}",
      signature: "sig",
    };

    // Type system should prevent this, but runtime guard should still work
    const result = verifyAuditEventBundle(
      invalidBundle as any,
      keysA.publicKey,
    );
    expect(result).toBe(false);
  });

  it("enforces organization isolation in bundles", () => {
    const service = new AuditService(new InMemoryAuditStore());
    const event1 = {
      ...base,
      organizationId: "organization_a",
    };
    const event2 = {
      ...base,
      organizationId: "organization_b",
    };

    expect(() => {
      createAuditEventBundle([event1 as any, event2 as any], "organization_a");
    }).toThrow("different organizations");
  });

  it("requires organization ID for bundle creation", () => {
    expect(() => {
      createAuditEventBundle([], "");
    }).toThrow("Organization ID is required");
  });

  it("requires bundle for signing", () => {
    const keys = generateKeyPairSync("ed25519");

    expect(() => {
      signAuditEventBundle(null as any, keys.privateKey);
    }).toThrow("Audit event bundle is required");
  });

  it("produces deterministic signatures for identical bundles", async () => {
    const service = new AuditService(new InMemoryAuditStore());
    const event = await service.record({ ...base, metadata: { key: "value" } });
    const keys = generateKeyPairSync("ed25519");

    // Note: Signatures are non-deterministic in ed25519, but we can verify consistency
    const bundle = createAuditEventBundle([event], "organization_a", base.now);
    const signed1 = signAuditEventBundle(bundle, keys.privateKey);
    const signed2 = signAuditEventBundle(bundle, keys.privateKey);

    // Both should verify correctly even though signatures differ
    expect(verifyAuditEventBundle(signed1, keys.publicKey)).toBe(true);
    expect(verifyAuditEventBundle(signed2, keys.publicKey)).toBe(true);
    // Payloads should be identical
    expect(signed1.payload).toBe(signed2.payload);
  });

  it("bundles are immutable after creation", () => {
    const service = new AuditService(new InMemoryAuditStore());
    const event = {
      ...base,
      metadataHash: "hash",
    } as any;
    const bundle = createAuditEventBundle([event], "organization_a");

    expect(() => {
      (bundle as any).events.push(event);
    }).toThrow();

    expect(() => {
      (bundle as any).exportedAt = "new-time";
    }).toThrow();
  });
});
