import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  loadRecoveryState,
  saveRecoveryState
} from "../src/recovery/checkpoint-store.js";

describe("NIGHTWATCH checkpoint persistence", () => {
  it("saves and restores a checkpoint with completed scanner state", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "nightwatch-test-")
    );

    try {
      const filePath = path.join(directory, "recovery.json");

      const checkpoint = {
        id: "checkpoint-1",
        phase: "after_superstep" as const,
        superstep: 1,
        createdAt: new Date().toISOString(),
        completedNodeIds: ["input", "scanner"],
        scheduledNodeIds: ["fixer"],
        matchedEdgeIds: ["input-scanner", "scanner-fixer"],
        nextNodeIds: ["fixer"],
        state: {}
      };

      const state = {
        project: "NIGHTWATCH AI",
        runId: "test-run-1",
        startedAt: new Date().toISOString(),
        input: "const answer = 42;",
        checkpoint,
        steps: [],
        checkpoints: [checkpoint]
      };

      await saveRecoveryState(filePath, state);

      const restored = await loadRecoveryState(filePath);

      expect(restored.runId).toBe("test-run-1");
      expect(restored.checkpoint.completedNodeIds).toContain("scanner");
      expect(restored.checkpoint.nextNodeIds).toEqual(["fixer"]);
      expect(restored.input).toBe("const answer = 42;");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects incomplete recovery data", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "nightwatch-test-")
    );

    try {
      const filePath = path.join(directory, "invalid.json");

      const { writeFile } = await import("node:fs/promises");
      await writeFile(filePath, JSON.stringify({ runId: "broken" }));

      await expect(loadRecoveryState(filePath)).rejects.toThrow(
        "Invalid or incomplete recovery state"
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
