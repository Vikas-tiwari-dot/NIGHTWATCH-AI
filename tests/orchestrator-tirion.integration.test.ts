import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  fetchSonarIssues: vi.fn(),
  collectTargetedSource: vi.fn(),
  requestHumanApproval: vi.fn(),
  appendRunLogEvent: vi.fn(),
  createOmega: vi.fn(),
  createProviderFromModel: vi.fn()
}));

vi.mock("@future-agi/omega-core/workflow", () => ({
  AgentWorkflowRunner: class {
    constructor() {}
    run(...args: any[]) {
      return mocks.run(...args);
    }
    resume(...args: any[]) {
      return mocks.run(...args);
    }
  }
}));

vi.mock("@future-agi/omega-core/framework", () => ({
  createOmega: mocks.createOmega
}));

vi.mock("@future-agi/omega-core", () => ({
  createProviderFromModel: mocks.createProviderFromModel
}));

vi.mock("../src/omega/workflow.js", () => ({
  nightwatchWorkflow: { workflow: {} }
}));

vi.mock("../src/services/sonarqube.js", () => ({
  fetchSonarIssues: mocks.fetchSonarIssues
}));

vi.mock("../src/services/source-collector.js", () => ({
  collectTargetedSource: mocks.collectTargetedSource
}));

vi.mock("../src/services/run-logger.js", () => ({
  appendRunLogEvent: mocks.appendRunLogEvent
}));

vi.mock("../src/services/approval.js", () => ({
  hashProposal: () => "a".repeat(64),
  requestHumanApproval: mocks.requestHumanApproval
}));

vi.mock("../src/recovery/checkpoint-store.js", () => ({
  saveRecoveryState: vi.fn(),
  loadRecoveryState: vi.fn()
}));

import { runNightwatch } from "../src/orchestrator.js";

describe("NIGHTWATCH real Tirion integration", () => {
  afterEach(() => {
    process.exitCode = 0;
    vi.clearAllMocks();
  });

  it("sends an Omega proposal through the real Tirion CLI", async () => {
    const sourceContext = [
      "1: // Requirement: exampleValue must return 2.",
      "2: export function exampleValue(): number {",
      "3:   return 1;",
      "4: }"
    ].join("\n");

    const proposal = [
      "--- a/src/example.ts",
      "+++ b/src/example.ts",
      "@@ -1,4 +1,4 @@",
      " // Requirement: exampleValue must return 2.",
      " export function exampleValue(): number {",
      "-  return 1;",
      "+  return 2;",
      " }"
    ].join("\n");

    mocks.fetchSonarIssues.mockResolvedValue({
      issues: [{ key: "INTEGRATION-TEST" }],
      total: 1
    });

    mocks.collectTargetedSource.mockResolvedValue(sourceContext);

    mocks.createProviderFromModel.mockReturnValue({ id: "test-provider" });
    mocks.createOmega.mockReturnValue({ runtime: {} });

    mocks.run.mockResolvedValue({
      status: "succeeded",
      steps: [
        {
          nodeId: "fixer",
          output: { content: proposal }
        }
      ]
    });

    mocks.appendRunLogEvent.mockResolvedValue(undefined);

    // Simulate an explicit human rejection if Tirion approves.
    // This test never applies a patch.
    mocks.requestHumanApproval.mockResolvedValue({
      status: "REJECTED",
      proposalHash: "a".repeat(64),
      requestedAt: new Date().toISOString(),
      decidedAt: new Date().toISOString()
    });

    await runNightwatch({
      resumeMode: false,
      crashAfterScanner: false,
      checkpointPath: "runs/tirion-integration-test-recovery.json"
    });

    expect(mocks.run).toHaveBeenCalledOnce();

    const evidenceCall = await import("node:fs/promises");
    const files = await evidenceCall.readdir("runs");

    const evidenceFiles = files
      .filter((file) => /^\d{4}-\d{2}-\d{2}T.*\.json$/.test(file))
      .sort();

    expect(evidenceFiles.length).toBeGreaterThan(0);

    const latestEvidence = await evidenceCall.readFile(
      `runs/${evidenceFiles[evidenceFiles.length - 1]}`,
      "utf8"
    );

    const evidence = JSON.parse(latestEvidence);

    expect(evidence.tirionReview).not.toBeNull();
    expect(["APPROVE", "REJECT"]).toContain(
      evidence.tirionReview.verdict
    );
    expect(evidence.tirionReview.recommendation.trim().length).toBeGreaterThan(0);
    expect(evidence.humanApprovalRequired).toBe(true);
    expect(evidence.patchApplied).toBe(false);
    expect(evidence.patchApplicationAvailable).toBe(false);

    if (evidence.tirionReview.verdict === "APPROVE") {
      expect(mocks.requestHumanApproval).toHaveBeenCalledOnce();
      expect(evidence.approval.status).toBe("REJECTED");
    } else {
      expect(mocks.requestHumanApproval).not.toHaveBeenCalled();
      expect(evidence.approval.status).toBe("BLOCKED");
    }

    console.log("\nREAL TIRION INTEGRATION RESULT");
    console.log("Verdict:", evidence.tirionReview.verdict);
    console.log("Human approval required:", evidence.humanApprovalRequired);
    console.log("Patch applied:", evidence.patchApplied);
  }, 240000);
});
