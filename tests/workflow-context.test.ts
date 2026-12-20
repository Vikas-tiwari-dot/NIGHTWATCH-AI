import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgentWorkflowRunner,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowStepResult
} from "@future-agi/omega-core/workflow";
import { createOmega } from "@future-agi/omega-core/framework";
import { createProviderFromModel } from "@future-agi/omega-core";
import { nightwatchWorkflow } from "../src/omega/workflow.js";

/**
 * These tests drive the real Omega workflow runner. Only the model call
 * (runtime.run) is replaced, so no network request or provider call is made,
 * and they observe the exact input each agent would have been sent.
 */

const SOURCE_MARKER = "SOURCE_EXCERPT_MARKER_7f3a";
const SCANNER_MARKER = "SCANNER_FINDING_MARKER_91bc";

const workflowInput = JSON.stringify({
  sourceCode: `--- FILE: src/a.ts (lines 1-1 of 1) ---\n1: const x = "${SOURCE_MARKER}";`,
  sonarIssues: [
    {
      key: "ISSUE-1",
      rule: "typescript:S1",
      severity: "MAJOR",
      type: "BUG",
      component: "project:src/a.ts",
      line: 1,
      message: "Example"
    }
  ],
  sonarIssueCount: 1
});

type Call = { agentId: string; text: string };

function createRuntime(calls: Call[]) {
  vi.stubEnv("GROQ_API_KEY", "test-key-never-used");

  const omega = createOmega({
    providers: [createProviderFromModel("groq:openai/gpt-oss-120b")]
  });
  const runtime = omega.runtime as any;

  runtime.run = async (agent: any, input: any) => {
    const text = typeof input === "string" ? input : JSON.stringify(input);
    calls.push({ agentId: agent.id, text });

    return {
      id: `run-${agent.id}`,
      agentId: agent.id,
      sessionId: "session",
      traceId: "trace",
      content:
        agent.id === "nightwatch-scanner"
          ? `File: src/a.ts line 1\nexcerpt: 1: const x = "${SCANNER_MARKER}";`
          : "no diff",
      toolResults: [],
      learningItems: [],
      memoriesWritten: []
    };
  };

  return runtime;
}

describe("workflow context passed to agents", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sends the bounded workflow input to the scanner only", async () => {
    const calls: Call[] = [];
    const runner = new AgentWorkflowRunner({
      runtime: createRuntime(calls),
      durability: "sync"
    } as any);

    const result = await runner.run(nightwatchWorkflow.workflow, {
      input: workflowInput
    });

    expect(result.status).toBe("succeeded");
    expect(calls.map((call) => call.agentId)).toEqual([
      "nightwatch-scanner",
      "nightwatch-fixer"
    ]);
    expect(calls[0].text).toContain(SOURCE_MARKER);
    expect(calls[0].text).toContain("ISSUE-1");
  });

  it("does not pass the original source input to the fixer again", async () => {
    const calls: Call[] = [];
    const runner = new AgentWorkflowRunner({
      runtime: createRuntime(calls),
      durability: "sync"
    } as any);

    await runner.run(nightwatchWorkflow.workflow, { input: workflowInput });

    const fixerInput = calls.find(
      (call) => call.agentId === "nightwatch-fixer"
    )!.text;

    expect(fixerInput).not.toContain(SOURCE_MARKER);
    expect(fixerInput).not.toContain("ISSUE-1");
    expect(fixerInput).not.toContain("sonarIssues");
    expect(fixerInput).not.toContain("sourceCode");
    expect(fixerInput).toContain(SCANNER_MARKER);
  });

  it("keeps the fixer input small relative to the original input", async () => {
    const calls: Call[] = [];
    const runner = new AgentWorkflowRunner({
      runtime: createRuntime(calls),
      durability: "sync"
    } as any);

    const largeSource = "x".repeat(8_000);

    await runner.run(nightwatchWorkflow.workflow, {
      input: JSON.stringify({
        sourceCode: largeSource,
        sonarIssues: [],
        sonarIssueCount: 0
      })
    });

    const [scannerCall, fixerCall] = calls;

    expect(scannerCall.text.length).toBeGreaterThan(largeSource.length);
    expect(fixerCall.text.length).toBeLessThan(largeSource.length / 4);
  });

  it("resumes from a scanner checkpoint under the current graph without re-running the scanner or re-sending source to the fixer", async () => {
    const firstCalls: Call[] = [];
    const steps: AgentWorkflowStepResult[] = [];
    const checkpoints: AgentWorkflowCheckpoint[] = [];

    const first = new AgentWorkflowRunner({
      runtime: createRuntime(firstCalls),
      durability: "sync",
      onEvent: (event: any) => {
        if (event.kind === "workflow.step.finished" && event.step) {
          steps.push(event.step);
        }
      },
      onCheckpoint: (checkpoint: AgentWorkflowCheckpoint) => {
        checkpoints.push(checkpoint);
      }
    } as any);

    await first.run(nightwatchWorkflow.workflow, { input: workflowInput });

    const afterScanner = checkpoints.find(
      (checkpoint) =>
        checkpoint.completedNodeIds.includes("scanner") &&
        !checkpoint.completedNodeIds.includes("fixer")
    );

    expect(afterScanner).toBeDefined();

    const resumedCalls: Call[] = [];
    const resumed = new AgentWorkflowRunner({
      runtime: createRuntime(resumedCalls),
      durability: "sync"
    } as any);

    const result = await resumed.resume(
      nightwatchWorkflow.workflow,
      { input: workflowInput },
      {
        checkpoint: afterScanner!,
        previousSteps: steps.filter((step) => step.nodeId !== "fixer"),
        previousCheckpoints: checkpoints,
        runId: "original-run-id"
      }
    );

    expect(result.status).toBe("succeeded");
    expect(resumedCalls.map((call) => call.agentId)).toEqual([
      "nightwatch-fixer"
    ]);
    expect(resumedCalls[0].text).toContain(SCANNER_MARKER);
    expect(resumedCalls[0].text).not.toContain(SOURCE_MARKER);
  });
});
