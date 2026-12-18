import { describe, expect, it } from "vitest";
import { planPurge, planReferenceRunCleanup, planPruneBackupGenerations } from "./retention.js";

describe("retention purge", () => {
  it("selects only expired non-deleted artifacts", () => {
    expect(
      planPurge(
        [
          { id: "a", expiresAt: "2026-09-11T00:00:00.000Z", status: "finalized" },
          { id: "b", expiresAt: "2026-09-13T00:00:00.000Z", status: "finalized" },
          { id: "c", expiresAt: "2026-09-10T00:00:00.000Z", status: "deleted" },
        ],
        new Date("2026-09-12T00:00:00.000Z"),
      ),
    ).toEqual(["a"]);
  });
});

describe("backup generation pruning", () => {
  it("selects only expired non-deleted generations", () => {
    expect(
      planPruneBackupGenerations(
        [
          { id: "gen_1", createdAt: "2026-09-01T00:00:00.000Z", expiresAt: "2026-09-11T00:00:00.000Z", status: "available" },
          { id: "gen_2", createdAt: "2026-09-02T00:00:00.000Z", expiresAt: "2026-09-13T00:00:00.000Z", status: "available" },
          { id: "gen_3", createdAt: "2026-09-03T00:00:00.000Z", expiresAt: "2026-09-10T00:00:00.000Z", status: "deleted" },
        ],
        new Date("2026-09-12T00:00:00.000Z"),
      ),
    ).toEqual(["gen_1"]);
  });

  it("skips generations with active legal holds", () => {
    expect(
      planPruneBackupGenerations(
        [
          { 
            id: "gen_held", 
            createdAt: "2026-09-01T00:00:00.000Z", 
            expiresAt: "2026-09-10T00:00:00.000Z", 
            status: "available",
            legalHold: {
              holdId: "hold_1",
              tenantId: "org_1",
              reason: "Litigation hold",
              appliedBy: "operator_1",
              appliedAt: "2026-09-01T00:00:00.000Z",
              active: true
            }
          },
          { 
            id: "gen_expired", 
            createdAt: "2026-09-02T00:00:00.000Z", 
            expiresAt: "2026-09-10T00:00:00.000Z", 
            status: "available" 
          },
        ],
        new Date("2026-09-12T00:00:00.000Z"),
      ),
    ).toEqual(["gen_expired"]);
  });

  it("includes generations at exact expiration boundary", () => {
    expect(
      planPruneBackupGenerations(
        [
          { id: "gen_boundary", createdAt: "2026-09-01T00:00:00.000Z", expiresAt: "2026-09-12T00:00:00.000Z", status: "available" },
        ],
        new Date("2026-09-12T00:00:00.000Z"),
      ),
    ).toEqual(["gen_boundary"]);
  });

  it("excludes generations expiring after current time", () => {
    expect(
      planPruneBackupGenerations(
        [
          { id: "gen_future", createdAt: "2026-09-01T00:00:00.000Z", expiresAt: "2026-09-12T00:00:01.000Z", status: "available" },
        ],
        new Date("2026-09-12T00:00:00.000Z"),
      ),
    ).toEqual([]);
  });

  it("skips already deleted generations", () => {
    expect(
      planPruneBackupGenerations(
        [
          { id: "gen_deleted", createdAt: "2026-09-01T00:00:00.000Z", expiresAt: "2026-09-10T00:00:00.000Z", status: "deleted" },
          { id: "gen_expired", createdAt: "2026-09-02T00:00:00.000Z", expiresAt: "2026-09-10T00:00:00.000Z", status: "available" },
        ],
        new Date("2026-09-12T00:00:00.000Z"),
      ),
    ).toEqual(["gen_expired"]);
  });

  it("handles released legal holds correctly", () => {
    expect(
      planPruneBackupGenerations(
        [
          { 
            id: "gen_released", 
            createdAt: "2026-09-01T00:00:00.000Z", 
            expiresAt: "2026-09-10T00:00:00.000Z", 
            status: "available",
            legalHold: {
              holdId: "hold_1",
              tenantId: "org_1",
              reason: "Litigation hold",
              appliedBy: "operator_1",
              appliedAt: "2026-09-01T00:00:00.000Z",
              releasedBy: "operator_2",
              releasedAt: "2026-09-02T00:00:00.000Z",
              active: false
            }
          },
        ],
        new Date("2026-09-12T00:00:00.000Z"),
      ),
    ).toEqual(["gen_released"]);
  });

  it("returns empty array when no generations are eligible for pruning", () => {
    expect(
      planPruneBackupGenerations(
        [
          { id: "gen_1", createdAt: "2026-09-01T00:00:00.000Z", expiresAt: "2026-09-20T00:00:00.000Z", status: "available" },
          { id: "gen_2", createdAt: "2026-09-02T00:00:00.000Z", expiresAt: "2026-09-25T00:00:00.000Z", status: "available" },
        ],
        new Date("2026-09-12T00:00:00.000Z"),
      ),
    ).toEqual([]);
  });
});

describe("reference run cleanup", () => {
  it("selects only expired completed/failed runs", () => {
    const now = new Date("2026-12-01T00:00:00.000Z");
    expect(
      planReferenceRunCleanup(
        [
          {
            id: "run_1",
            organizationId: "org_1",
            createdAt: "2026-11-01T00:00:00.000Z",
            state: "completed",
          },
          {
            id: "run_2",
            organizationId: "org_1",
            createdAt: "2026-11-20T00:00:00.000Z",
            state: "completed",
          },
          {
            id: "run_3",
            organizationId: "org_1",
            createdAt: "2026-10-01T00:00:00.000Z",
            state: "failed",
          },
          {
            id: "run_4",
            organizationId: "org_1",
            createdAt: "2026-10-01T00:00:00.000Z",
            state: "running",
          },
          {
            id: "run_5",
            organizationId: "org_1",
            createdAt: "2026-10-01T00:00:00.000Z",
            state: "pending",
          },
        ],
        30,
        now,
      ),
    ).toEqual(["run_1", "run_3"]);
  });

  it("rejects invalid retention days", () => {
    expect(() => planReferenceRunCleanup([], 0)).toThrow("positive integer");
    expect(() => planReferenceRunCleanup([], -5)).toThrow("positive integer");
    expect(() => planReferenceRunCleanup([], 3.5)).toThrow("positive integer");
  });

  it("handles boundary: run expires exactly at retention threshold", () => {
    const now = new Date("2026-12-01T00:00:00.000Z");
    // 30 days before = 2026-11-01T00:00:00.000Z
    const result = planReferenceRunCleanup(
      [
        {
          id: "run_boundary",
          organizationId: "org_1",
          createdAt: "2026-11-01T00:00:00.000Z",
          state: "completed",
        },
      ],
      30,
      now,
    );
    expect(result).toEqual(["run_boundary"]);
  });

  it("handles boundary: run created just after retention threshold", () => {
    const now = new Date("2026-12-01T00:00:00.000Z");
    // 30 days before = 2026-11-01T00:00:00.000Z
    const result = planReferenceRunCleanup(
      [
        {
          id: "run_recent",
          organizationId: "org_1",
          createdAt: "2026-11-01T00:00:01.000Z",
          state: "completed",
        },
      ],
      30,
      now,
    );
    expect(result).toEqual([]);
  });
});
