import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runnerOptions: undefined as any,
  run: vi.fn(),
  resume: vi.fn(),
  fetchSonarIssues: vi.fn(),
  collectSourceFiles: vi.fn(),
  reviewTirionProposal: vi.fn(),
  requestHumanApproval: vi.fn(),
  saveRecoveryState: vi.fn(),
  loadRecoveryState: vi.fn(),
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  appendRunLogEvent: vi.fn(),
  createOmega: vi.fn(),
  createProviderFromModel: vi.fn()
}));

vi.mock("node:fs/promises", () => ({
  mkdir: mocks.mkdir,
  writeFile: mocks.writeFile
}));

vi.mock("@future-agi/omega-core/workflow", () => ({
  AgentWorkflowRunner: class {
    constructor(options: any) {
      mocks.runnerOptions = options;
    }

    run(...args: any[]) {
      return mocks.run(...args);
    }

    resume(...args: any[]) {
      return mocks.resume(...args);
    }
  }
}));

vi.mock("@future-agi/omega-core/framework", () => ({
  createOmega: mocks.createOmega,
  agent: (config: any) => config,
  defineWorkflow: (config: any) => ({ workflow: config }),
  inputStep: (id: string) => ({ id, kind: "input" }),
  agentStep: (id: string, agent: any, config: any) => ({
    id,
    kind: "agent",
    agent,
    config
  }),
  outputStep: (id: string) => ({ id, kind: "output" })
}));

vi.mock("@future-agi/omega-core", () => ({
  createProviderFromModel: mocks.createProviderFromModel
}));

vi.mock("../src/services/sonarqube.js", () => ({
  fetchSonarIssues: mocks.fetchSonarIssues
}));

vi.mock("../src/services/source-collector.js", () => ({
  collectSourceFiles: mocks.collectSourceFiles
}));

vi.mock("../src/services/run-logger.js", () => ({
  appendRunLogEvent: mocks.appendRunLogEvent
}));

vi.mock("../src/services/tirion.js", () => ({
  reviewTirionProposal: mocks.reviewTirionProposal
}));

vi.mock("../src/services/approval.js", () => ({
  hashProposal: () => "a".repeat(64),
  requestHumanApproval: mocks.requestHumanApproval
}));

vi.mock("../src/recovery/checkpoint-store.js", () => ({
  saveRecoveryState: mocks.saveRecoveryState,
  loadRecoveryState: mocks.loadRecoveryState
}));

import { hasActualUnifiedDiff, runNightwatch } from "../src/orchestrator.js";

const checkpoint = {
  id: "checkpoint-1",
  phase: "running",
  completedNodeIds: ["scanner"],
  nextNodeIds: ["fixer"]
} as any;

const workflowResult = {
  status: "succeeded",
  steps: [
    {
      nodeId: "fixer",
      output: { content: "--- a/src/example.ts\n+++ b/src/example.ts\n@@ -1 +1 @@\n-old\n+new" }
    }
  ]
} as any;

const recoveryState = {
  project: "NIGHTWATCH AI",
  runId: "run-previous",
  startedAt: "2026-12-19T00:00:00.000Z",
  input: '{"sourceCode":"existing source"}',
  checkpoint,
  steps: [],
  checkpoints: []
} as any;

describe("NIGHTWATCH orchestrator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.exitCode = 0;

    mocks.mkdir.mockResolvedValue(undefined);
    mocks.writeFile.mockResolvedValue(undefined);
    mocks.appendRunLogEvent.mockResolvedValue(undefined);
    mocks.saveRecoveryState.mockResolvedValue(undefined);

    mocks.fetchSonarIssues.mockResolvedValue({
      issues: [{ key: "ISSUE-1" }],
      total: 1
    });

    mocks.collectSourceFiles.mockResolvedValue("source code");

    mocks.reviewTirionProposal.mockResolvedValue({
      verdict: "APPROVE",
      humanApprovalRequired: true
    });

    mocks.requestHumanApproval.mockResolvedValue({
      status: "APPROVED",
      proposalHash: "a".repeat(64),
      requestedAt: "2026-12-19T10:00:00.000Z",
      decidedAt: "2026-12-19T10:01:00.000Z"
    });

    mocks.createProviderFromModel.mockReturnValue({ id: "provider" });
    mocks.createOmega.mockReturnValue({ runtime: {} });

    mocks.run.mockResolvedValue(workflowResult);
    mocks.resume.mockResolvedValue(workflowResult);
  });

  it("runs a new workflow and writes evidence", async () => {
    await runNightwatch({
      resumeMode: false,
      crashAfterScanner: false,
      checkpointPath: "test-runs/recovery.json"
    });

    expect(mocks.fetchSonarIssues).toHaveBeenCalledOnce();
    expect(mocks.collectSourceFiles).toHaveBeenCalledOnce();
    expect(mocks.run).toHaveBeenCalledOnce();
    expect(mocks.resume).not.toHaveBeenCalled();

    expect(mocks.reviewTirionProposal).toHaveBeenCalledWith(
      expect.objectContaining({
        proposal: [
          "--- a/src/example.ts",
          "+++ b/src/example.ts",
          "@@ -1 +1 @@",
          "-old",
          "+new"
        ].join("\n")
      })
    );

    expect(mocks.writeFile).toHaveBeenCalledOnce();

    const evidence = JSON.parse(mocks.writeFile.mock.calls[0][1]);

    expect(evidence.mode).toBe("new");
    expect(evidence.humanApprovalRequired).toBe(true);
    expect(evidence.patchApplied).toBe(false);
  });

  it("resumes from a saved checkpoint without fetching new source", async () => {
    mocks.loadRecoveryState.mockResolvedValue(recoveryState);

    await runNightwatch({
      resumeMode: true,
      checkpointPath: "test-runs/recovery.json"
    });

    expect(mocks.loadRecoveryState).toHaveBeenCalledOnce();
    expect(mocks.fetchSonarIssues).not.toHaveBeenCalled();
    expect(mocks.collectSourceFiles).not.toHaveBeenCalled();
    expect(mocks.resume).toHaveBeenCalledOnce();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("rejects a checkpoint that is already finished", async () => {
    mocks.loadRecoveryState.mockResolvedValue({
      ...recoveryState,
      checkpoint: { ...checkpoint, phase: "finished" }
    });

    await expect(
      runNightwatch({
        resumeMode: true,
        checkpointPath: "test-runs/recovery.json"
      })
    ).rejects.toThrow("Latest checkpoint is already finished.");

    expect(mocks.resume).not.toHaveBeenCalled();
  });

  it("saves checkpoints and handles workflow events", async () => {
    mocks.run.mockImplementation(async () => {
      mocks.runnerOptions.onEvent({
        kind: "workflow.step.finished",
        step: { nodeId: "scanner" }
      });

      mocks.runnerOptions.onEvent({
        kind: "workflow.step.failed",
        nodeId: "fixer",
        error: "simulated failure"
      });

      await mocks.runnerOptions.onCheckpoint(checkpoint, {
        workflowRunId: "run-new"
      });

      return workflowResult;
    });

    await runNightwatch({
      resumeMode: false,
      checkpointPath: "test-runs/recovery.json"
    });

    expect(mocks.saveRecoveryState).toHaveBeenCalledOnce();

    expect(mocks.saveRecoveryState).toHaveBeenCalledWith(
      "test-runs/recovery.json",
      expect.objectContaining({
        project: "NIGHTWATCH AI",
        runId: "run-new",
        checkpoint
      })
    );
  });

  it("does not run Tirion when the workflow fails", async () => {
    mocks.run.mockResolvedValue({
      status: "failed",
      steps: []
    });

    await runNightwatch({
      resumeMode: false,
      checkpointPath: "test-runs/recovery.json"
    });

    expect(mocks.reviewTirionProposal).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it("stops immediately after persisting the intentional crash checkpoint", async () => {
    const simulatedExit = new Error("SIMULATED_PROCESS_EXIT_91");
    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((() => {
        throw simulatedExit;
      }) as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    mocks.run.mockImplementation(async () => {
      mocks.runnerOptions.onEvent({
        kind: "workflow.step.finished",
        nodeId: "scanner",
        step: { nodeId: "scanner" }
      });
      await mocks.runnerOptions.onCheckpoint(checkpoint, {
        workflowRunId: "run-crash"
      });
      return workflowResult;
    });

    await expect(
      runNightwatch({
        resumeMode: false,
        crashAfterScanner: true,
        checkpointPath: "test-runs/crash.json"
      })
    ).rejects.toBe(simulatedExit);

    expect(mocks.saveRecoveryState).toHaveBeenCalledWith(
      "test-runs/crash.json",
      expect.objectContaining({
        runId: "run-crash",
        checkpoint
      })
    );
    expect(
      logSpy.mock.calls.flat().join("\\n")
    ).toContain("⚡ INTENTIONAL CRASH AFTER SCANNER");
    expect(logSpy).toHaveBeenCalledWith("Checkpoint safely persisted.");
    expect(exitSpy).toHaveBeenCalledWith(91);
    expect(mocks.reviewTirionProposal).not.toHaveBeenCalled();
    expect(mocks.writeFile).not.toHaveBeenCalled();
    expect(mocks.appendRunLogEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "workflow.step.finished",
        runId: "run-crash",
        details: { nodeId: "scanner" }
      })
    );
    expect(mocks.appendRunLogEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "checkpoint_saved",
        runId: "run-crash"
      })
    );
    expect(mocks.appendRunLogEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "intentional_crash",
        runId: "run-crash"
      })
    );

    const calls = mocks.appendRunLogEvent.mock.calls.map(([entry]) => entry.event);
    expect(calls.indexOf("workflow.step.finished")).toBeLessThan(
      calls.indexOf("checkpoint_saved")
    );
    expect(calls.indexOf("checkpoint_saved")).toBeLessThan(
      calls.indexOf("intentional_crash")
    );
  });

  it("uses CLI resume flag and default checkpoint path when options are omitted", async () => {
    const hadResume = process.argv.includes("--resume");

    if (!hadResume) {
      process.argv.push("--resume");
    }

    mocks.loadRecoveryState.mockResolvedValue(recoveryState);

    try {
      await runNightwatch();
    } finally {
      if (!hadResume) {
        process.argv.splice(process.argv.lastIndexOf("--resume"), 1);
      }
    }

    expect(mocks.loadRecoveryState).toHaveBeenCalledWith(
      "runs/recovery-state.json"
    );
    expect(mocks.resume).toHaveBeenCalledOnce();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("does not add a checkpoint when its ID already exists", async () => {
    mocks.loadRecoveryState.mockResolvedValue({
      ...recoveryState,
      checkpoints: [checkpoint]
    });

    mocks.resume.mockImplementation(async () => {
      await mocks.runnerOptions.onCheckpoint(checkpoint, {
        workflowRunId: "run-previous"
      });

      return workflowResult;
    });

    await runNightwatch({
      resumeMode: true,
      checkpointPath: "test-runs/recovery.json"
    });

    expect(mocks.saveRecoveryState).toHaveBeenCalledOnce();

    const savedState = mocks.saveRecoveryState.mock.calls[0][1];

    expect(savedState.checkpoints).toHaveLength(1);
    expect(savedState.checkpoints[0].id).toBe(checkpoint.id);
  });


  it("blocks human approval when Tirion rejects the proposal", async () => {
    mocks.reviewTirionProposal.mockResolvedValue({
      verdict: "REJECT",
      humanApprovalRequired: true
    });

    await runNightwatch({ resumeMode: false, checkpointPath: "test-runs/recovery.json" });

    expect(mocks.requestHumanApproval).not.toHaveBeenCalled();
    const evidence = JSON.parse(mocks.writeFile.mock.calls[0][1]);
    expect(evidence.approval.status).toBe("BLOCKED");
    expect(evidence.approval.reason).toContain("Tirion");
    expect(evidence.humanApprovalRequired).toBe(true);
    expect(process.exitCode).toBe(1);
    expect(evidence.patchApplied).toBe(false);
  });

  it("records human rejection without applying a patch", async () => {
    mocks.requestHumanApproval.mockResolvedValue({
      status: "REJECTED",
      proposalHash: "a".repeat(64),
      requestedAt: "2026-12-19T10:00:00.000Z",
      decidedAt: "2026-12-19T10:01:00.000Z",
      reason: "Exact proposal-bound confirmation was not provided."
    });

    await runNightwatch({ resumeMode: false, checkpointPath: "test-runs/recovery.json" });

    const evidence = JSON.parse(mocks.writeFile.mock.calls[0][1]);
    expect(evidence.approval.status).toBe("REJECTED");
    expect(process.exitCode).toBe(1);
    expect(evidence.patchApplied).toBe(false);
    expect(evidence.patchApplicationAvailable).toBe(false);
  });


  it("marks a no-op proposal NOT_REQUIRED and skips Tirion and human approval", async () => {
    mocks.run.mockResolvedValue({
      status: "succeeded",
      steps: [
        {
          nodeId: "fixer",
          output: { content: "No changes required." }
        }
      ]
    });

    await runNightwatch({
      resumeMode: false,
      checkpointPath: "test-runs/recovery.json"
    });

    expect(mocks.reviewTirionProposal).not.toHaveBeenCalled();
    expect(mocks.requestHumanApproval).not.toHaveBeenCalled();

    const evidence = JSON.parse(mocks.writeFile.mock.calls[0][1]);

    expect(evidence.approval.status).toBe("NOT_REQUIRED");
    expect(evidence.approval.reason).toContain("No code changes");
    expect(evidence.humanApprovalRequired).toBe(false);
    expect(evidence.patchApplied).toBe(false);
    expect(process.exitCode).toBe(0);
  });


  it("blocks approval when no proposal is generated", async () => {
    mocks.run.mockResolvedValue({
      status: "succeeded",
      steps: [{ nodeId: "fixer", output: { content: "" } }]
    });

    await runNightwatch({ resumeMode: false, checkpointPath: "test-runs/recovery.json" });

    expect(mocks.requestHumanApproval).not.toHaveBeenCalled();
    const evidence = JSON.parse(mocks.writeFile.mock.calls[0][1]);
    expect(evidence.approval.status).toBe("BLOCKED");
    expect(evidence.approval.reason).toContain("proposal");
    expect(process.exitCode).toBe(1);
    expect(evidence.patchApplied).toBe(false);
  });

});


describe("unified diff validation", () => {
  it("rejects a file header without a matching new-file header", () => {
    expect(hasActualUnifiedDiff(
      "--- a/src/example.ts\n+++ invalid\n@@ -1 +1 @@\n-old\n+new"
    )).toBe(false);
  });

  it("stops a file section when the next old-file header appears", () => {
    expect(hasActualUnifiedDiff(
      [
        "--- a/src/first.ts",
        "+++ b/src/first.ts",
        "@@ -1 +1 @@",
        " unchanged",
        "--- a/src/second.ts",
        "+++ b/src/second.ts"
      ].join("\n")
    )).toBe(false);
  });

  it("accepts a valid changed line in a unified diff", () => {
    expect(hasActualUnifiedDiff(
      "--- a/src/example.ts\n+++ b/src/example.ts\n@@ -1 +1 @@\n-old\n+new"
    )).toBe(true);
  });
});
