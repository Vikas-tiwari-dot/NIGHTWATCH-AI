import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  runnerOptions: undefined as any,
  run: vi.fn(),
  resume: vi.fn(),
  fetchSonarIssues: vi.fn(),
  collectTargetedSource: vi.fn(),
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
  collectTargetedSource: mocks.collectTargetedSource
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
  input: JSON.stringify({
    sourceCode: "existing source",
    sonarIssues: [],
    sonarIssueCount: 0
  }),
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

    mocks.collectTargetedSource.mockResolvedValue("source code");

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
    expect(mocks.collectTargetedSource).toHaveBeenCalledOnce();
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
    expect(mocks.collectTargetedSource).not.toHaveBeenCalled();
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

  describe("non-interactive (continuous runner) behavior", () => {
    const blockedApproval = {
      status: "BLOCKED",
      proposalHash: "a".repeat(64),
      requestedAt: "2026-01-01T00:00:00.000Z",
      decidedAt: "2026-01-01T00:00:01.000Z",
      reason: "Non-interactive run: human approval cannot be requested."
    };

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("exits 3 (not a failure) when a successful workflow awaits human review", async () => {
      vi.stubEnv("NIGHTWATCH_NON_INTERACTIVE", "1");
      mocks.requestHumanApproval.mockResolvedValue(blockedApproval);

      await runNightwatch({
        resumeMode: false,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(process.exitCode).toBe(3);
    });

    it("also exits 3 when Tirion rejects an actionable proposal", async () => {
      vi.stubEnv("NIGHTWATCH_NON_INTERACTIVE", "1");
      mocks.reviewTirionProposal.mockResolvedValue({
        verdict: "REJECT",
        humanApprovalRequired: true
      });

      await runNightwatch({
        resumeMode: false,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(mocks.requestHumanApproval).not.toHaveBeenCalled();
      expect(process.exitCode).toBe(3);
    });

    it("still exits 1 when the workflow itself fails", async () => {
      vi.stubEnv("NIGHTWATCH_NON_INTERACTIVE", "1");
      mocks.run.mockResolvedValue({ ...workflowResult, status: "failed" });

      await runNightwatch({
        resumeMode: false,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(process.exitCode).toBe(1);
    });

    it("keeps exit code 1 for a blocked approval in interactive mode", async () => {
      mocks.requestHumanApproval.mockResolvedValue(blockedApproval);

      await runNightwatch({
        resumeMode: false,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(process.exitCode).toBe(1);
    });
  });

  describe("malformed diffs are not treated as 'no changes'", () => {
    it("sends a diff-like proposal that fails strict validation through Tirion and approval", async () => {
      mocks.run.mockResolvedValue({
        status: "succeeded",
        steps: [
          {
            nodeId: "fixer",
            output: {
              content: "--- src/example.ts\n+++ src/example.ts\n@@ -1 +1 @@\n-old\n+new"
            }
          }
        ]
      });

      await runNightwatch({
        resumeMode: false,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(mocks.reviewTirionProposal).toHaveBeenCalledOnce();
      expect(mocks.requestHumanApproval).toHaveBeenCalledOnce();

      const evidence = JSON.parse(mocks.writeFile.mock.calls[0][1]);

      expect(evidence.humanApprovalRequired).toBe(true);
      expect(evidence.approval.status).not.toBe("NOT_REQUIRED");
    });
  });

  describe("run IDs in monitoring and evidence", () => {
    it("logs workflow_started for a new run under its real run ID, never a placeholder", async () => {
      mocks.run.mockImplementation(async () => {
        await mocks.runnerOptions.onCheckpoint(checkpoint, {
          workflowRunId: "run-real"
        });

        return workflowResult;
      });

      await runNightwatch({
        resumeMode: false,
        checkpointPath: "test-runs/recovery.json"
      });

      const events = mocks.appendRunLogEvent.mock.calls.map((call) => call[0]);
      const started = events.find((event) => event.event === "workflow_started");

      expect(started).toEqual({
        event: "workflow_started",
        runId: "run-real",
        details: { mode: "new" }
      });
      expect(events.every((event) => event.runId === "run-real")).toBe(true);
    });

    it("writes the run ID into the evidence file", async () => {
      mocks.run.mockImplementation(async () => {
        await mocks.runnerOptions.onCheckpoint(checkpoint, {
          workflowRunId: "run-real"
        });

        return workflowResult;
      });

      await runNightwatch({
        resumeMode: false,
        checkpointPath: "test-runs/recovery.json"
      });

      const evidence = JSON.parse(mocks.writeFile.mock.calls[0][1]);

      expect(evidence.runId).toBe("run-real");
    });

    it("logs workflow_started immediately for a resumed run under the original ID", async () => {
      mocks.loadRecoveryState.mockResolvedValue({
        ...recoveryState,
        input: JSON.stringify({
          sourceCode: "",
          sonarIssues: [],
          sonarIssueCount: 0
        })
      });

      await runNightwatch({
        resumeMode: true,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(mocks.appendRunLogEvent.mock.calls[0][0]).toEqual({
        event: "workflow_started",
        runId: "run-previous",
        details: { mode: "resumed" }
      });
    });
  });

  describe("payload protection", () => {
    const sonarIssue = {
      key: "ISSUE-1",
      rule: "typescript:S1",
      severity: "MAJOR",
      type: "BUG",
      component: "Vikas-tiwari-dot_NIGHTWATCH-AI:src/example.ts",
      line: 3,
      message: "Example"
    };

    const input = (overrides: Record<string, unknown> = {}) =>
      JSON.stringify({
        sourceCode: "existing source",
        sonarIssues: [],
        sonarIssueCount: 0,
        ...overrides
      });

    it("collects only the source targeted by the SonarCloud issues", async () => {
      mocks.fetchSonarIssues.mockResolvedValue({
        issues: [sonarIssue],
        total: 1
      });
      mocks.collectTargetedSource.mockResolvedValue("3: targeted excerpt");

      await runNightwatch({
        resumeMode: false,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(mocks.collectTargetedSource).toHaveBeenCalledWith([sonarIssue]);

      const workflowInput = JSON.parse(mocks.run.mock.calls[0][1].input);

      expect(workflowInput).toEqual({
        sourceCode: "3: targeted excerpt",
        sonarIssues: [sonarIssue],
        sonarIssueCount: 1
      });
    });

    it("gives Tirion only the selected source excerpts, not the whole workflow input", async () => {
      mocks.fetchSonarIssues.mockResolvedValue({
        issues: [sonarIssue],
        total: 1
      });
      mocks.collectTargetedSource.mockResolvedValue("3: targeted excerpt");

      await runNightwatch({
        resumeMode: false,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(mocks.reviewTirionProposal).toHaveBeenCalledWith(
        expect.objectContaining({ sourceContext: "3: targeted excerpt" })
      );

      const tirionInput = mocks.reviewTirionProposal.mock.calls[0][0];

      expect(tirionInput.sourceContext).not.toContain("sonarIssues");
    });

    it("does not read any source when SonarCloud reports no issues", async () => {
      mocks.fetchSonarIssues.mockResolvedValue({ issues: [], total: 0 });

      await runNightwatch({
        resumeMode: false,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(mocks.collectTargetedSource).not.toHaveBeenCalled();
      expect(JSON.parse(mocks.run.mock.calls[0][1].input).sourceCode).toBe("");
    });

    it("rejects oversized source context before Omega starts", async () => {
      mocks.fetchSonarIssues.mockResolvedValue({
        issues: [sonarIssue],
        total: 1
      });
      mocks.collectTargetedSource.mockResolvedValue("x".repeat(20_000));

      await expect(
        runNightwatch({
          resumeMode: false,
          checkpointPath: "test-runs/recovery.json"
        })
      ).rejects.toThrow(/Source context is 20000 bytes.*Nothing was truncated/);

      expect(mocks.run).not.toHaveBeenCalled();
      expect(mocks.createProviderFromModel).not.toHaveBeenCalled();
      expect(mocks.appendRunLogEvent).not.toHaveBeenCalled();
      expect(mocks.writeFile).not.toHaveBeenCalled();
      expect(mocks.saveRecoveryState).not.toHaveBeenCalled();
    });

    it("rejects an oversized total workflow input before Omega starts", async () => {
      const issues = Array.from({ length: 300 }, (_, index) => ({
        ...sonarIssue,
        key: `ISSUE-${index}`,
        message: "m".repeat(60)
      }));

      mocks.fetchSonarIssues.mockResolvedValue({
        issues,
        total: issues.length
      });
      mocks.collectTargetedSource.mockResolvedValue("3: small");

      await expect(
        runNightwatch({
          resumeMode: false,
          checkpointPath: "test-runs/recovery.json"
        })
      ).rejects.toThrow(/Workflow input is \d+ bytes/);

      expect(mocks.run).not.toHaveBeenCalled();
    });

    it("stops before Omega when the source collector rejects a path", async () => {
      mocks.fetchSonarIssues.mockResolvedValue({
        issues: [{ ...sonarIssue, component: "proj:../../etc/passwd" }],
        total: 1
      });
      mocks.collectTargetedSource.mockRejectedValue(
        new Error("Unsupported SonarCloud component")
      );

      await expect(
        runNightwatch({
          resumeMode: false,
          checkpointPath: "test-runs/recovery.json"
        })
      ).rejects.toThrow("Unsupported SonarCloud component");

      expect(mocks.run).not.toHaveBeenCalled();
    });

    it("propagates SonarCloud retrieval failures without starting Omega", async () => {
      mocks.fetchSonarIssues.mockRejectedValue(
        new Error("SonarQube reported 2000 unresolved issues but only 1000 could be retrieved")
      );

      await expect(
        runNightwatch({
          resumeMode: false,
          checkpointPath: "test-runs/recovery.json"
        })
      ).rejects.toThrow(/could be retrieved/);

      expect(mocks.collectTargetedSource).not.toHaveBeenCalled();
      expect(mocks.run).not.toHaveBeenCalled();
    });

    it.each([
      [
        "an oversized legacy input",
        JSON.stringify({
          sourceCode: "x".repeat(34_000),
          sonarIssues: [],
          sonarIssueCount: 0
        }),
        /Workflow input is \d+ bytes/
      ],
      ["input that is not JSON", "{broken", /not valid JSON/],
      ["input missing required fields", '{"sourceCode":"only"}', /'sonarIssues' must be an array/],
      [
        "an issue count that does not match its issues",
        JSON.stringify({
          sourceCode: "",
          sonarIssues: [{}],
          sonarIssueCount: 400
        }),
        /partial results/
      ]
    ])("refuses to resume with %s", async (_name, recoveredInput, message) => {
      mocks.loadRecoveryState.mockResolvedValue({
        ...recoveryState,
        input: recoveredInput
      });

      await expect(
        runNightwatch({
          resumeMode: true,
          checkpointPath: "test-runs/recovery.json"
        })
      ).rejects.toThrow(/Recovered checkpoint input is not safe to resume/);

      await expect(
        runNightwatch({
          resumeMode: true,
          checkpointPath: "test-runs/recovery.json"
        })
      ).rejects.toThrow(message);

      expect(mocks.resume).not.toHaveBeenCalled();
      expect(mocks.run).not.toHaveBeenCalled();
      expect(mocks.createProviderFromModel).not.toHaveBeenCalled();
      expect(mocks.saveRecoveryState).not.toHaveBeenCalled();
      expect(mocks.appendRunLogEvent).not.toHaveBeenCalled();
    });

    it("resumes with the validated recovered input, original run ID, and recovered source excerpts for Tirion", async () => {
      mocks.loadRecoveryState.mockResolvedValue({
        ...recoveryState,
        input: input({ sourceCode: "7: recovered excerpt" })
      });

      await runNightwatch({
        resumeMode: true,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(mocks.resume).toHaveBeenCalledWith(
        expect.anything(),
        {
          input: input({ sourceCode: "7: recovered excerpt" })
        },
        expect.objectContaining({ runId: "run-previous" })
      );
      expect(mocks.reviewTirionProposal).toHaveBeenCalledWith(
        expect.objectContaining({ sourceContext: "7: recovered excerpt" })
      );
    });

    it("still preserves the original run ID in saved checkpoints when Omega reports a fresh one", async () => {
      mocks.loadRecoveryState.mockResolvedValue({
        ...recoveryState,
        input: input()
      });

      mocks.resume.mockImplementation(async () => {
        await mocks.runnerOptions.onCheckpoint(checkpoint, {
          workflowRunId: "run-fresh-from-omega"
        });

        return workflowResult;
      });

      await runNightwatch({
        resumeMode: true,
        checkpointPath: "test-runs/recovery.json"
      });

      expect(mocks.saveRecoveryState.mock.calls[0][1].runId).toBe(
        "run-previous"
      );

      for (const [event] of mocks.appendRunLogEvent.mock.calls) {
        expect(event.runId).toBe("run-previous");
      }
    });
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
