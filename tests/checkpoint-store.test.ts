import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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

  describe("strict recovery-state validation", () => {
    const checkpoint = {
      id: "checkpoint-1",
      phase: "after_superstep",
      completedNodeIds: ["scanner"],
      nextNodeIds: ["fixer"]
    };

    const valid = {
      project: "NIGHTWATCH AI",
      runId: "run-1",
      startedAt: "2026-12-20T00:00:00.000Z",
      input: "{}",
      checkpoint,
      steps: [],
      checkpoints: [checkpoint]
    };

    async function load(data: unknown) {
      const directory = await mkdtemp(path.join(tmpdir(), "nightwatch-test-"));

      try {
        const filePath = path.join(directory, "recovery.json");
        await writeFile(filePath, JSON.stringify(data), "utf8");
        return await loadRecoveryState(filePath);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }

    it("accepts a well-formed state", async () => {
      await expect(load(valid)).resolves.toMatchObject({ runId: "run-1" });
    });

    it.each([
      ["a non-object", [1, 2]],
      ["a null value", null],
      ["a non-string project", { ...valid, project: 1 }],
      ["an empty run ID", { ...valid, runId: "" }],
      ["a numeric run ID", { ...valid, runId: 7 }],
      ["an invalid start date", { ...valid, startedAt: "not a date" }],
      ["a non-string input", { ...valid, input: { a: 1 } }],
      ["a null checkpoint", { ...valid, checkpoint: null }],
      ["a checkpoint without a phase", { ...valid, checkpoint: { ...checkpoint, phase: undefined } }],
      ["a checkpoint with non-string node IDs", { ...valid, checkpoint: { ...checkpoint, completedNodeIds: [1] } }],
      ["a checkpoint without an ID", { ...valid, checkpoint: { ...checkpoint, id: "" } }],
      ["non-array steps", { ...valid, steps: "x" }],
      ["non-array checkpoints", { ...valid, checkpoints: {} }],
      ["a malformed history entry", { ...valid, checkpoints: [checkpoint, null] }]
    ])("rejects %s", async (_name, data) => {
      await expect(load(data)).rejects.toThrow(
        /Invalid or incomplete recovery state/
      );
    });
  });
});
