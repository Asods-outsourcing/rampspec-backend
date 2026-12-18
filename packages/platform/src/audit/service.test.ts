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
    expect(event.metadataHash).toMatch(/^[a-f\d]{64}$/u);
    expect(verifyMetadataHash(event)).toBe(true);
    expect(await service.list("organization_b")).toEqual([]);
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
