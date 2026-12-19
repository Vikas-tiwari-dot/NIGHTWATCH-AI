import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { appendRunLogEvent } from "../src/services/run-logger.js";

describe("NIGHTWATCH append-only monitoring logger", () => {
  it("appends timestamped JSONL events without overwriting previous events", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "nightwatch-logs-"));

    try {
      const filePath = path.join(directory, "nested", "monitoring.jsonl");

      await appendRunLogEvent({
        event: "workflow_started",
        runId: "test-run"
      }, filePath);

      await appendRunLogEvent({
        event: "checkpoint_saved",
        runId: "test-run",
        details: { phase: "running" }
      }, filePath);

      const content = await readFile(filePath, "utf8");
      const records = content.trim().split("\n").map((line) => JSON.parse(line));

      expect(records).toHaveLength(2);
      expect(records[0].event).toBe("workflow_started");
      expect(records[1].event).toBe("checkpoint_saved");
      expect(records.every((record) => record.runId === "test-run")).toBe(true);
      expect(records.every((record) => !Number.isNaN(Date.parse(record.timestamp)))).toBe(true);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("preserves a supplied timestamp", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "nightwatch-logs-"));

    try {
      const filePath = path.join(directory, "monitoring.jsonl");
      const timestamp = "2026-12-19T12:00:00.000Z";

      await appendRunLogEvent({
        event: "test_event",
        timestamp
      }, filePath);

      const record = JSON.parse(await readFile(filePath, "utf8"));
      expect(record.timestamp).toBe(timestamp);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
