
import { mkdir, writeFile } from "node:fs/promises";
import {
  AgentWorkflowRunner,
  type AgentWorkflowCheckpoint,
  type AgentWorkflowStepResult
} from "@future-agi/omega-core/workflow";
import { createOmega } from "@future-agi/omega-core/framework";
import { createProviderFromModel } from "@future-agi/omega-core";
import { nightwatchWorkflow } from "./omega/workflow.js";
import { fetchSonarIssues } from "./services/sonarqube.js";
import { reviewTirionProposal } from "./services/tirion.js";
import { appendRunLogEvent } from "./services/run-logger.js";
import { hashProposal, requestHumanApproval } from "./services/approval.js";
import { EXIT_BLOCKED_PENDING_REVIEW, isNonInteractive } from "./exit-codes.js";
import { collectTargetedSource } from "./services/source-collector.js";
import {
  buildWorkflowInput,
  parseWorkflowInput
} from "./services/payload-guard.js";
import {
  loadRecoveryState,
  saveRecoveryState,
  type RecoveryState
} from "./recovery/checkpoint-store.js";

export function extractProposal(output: unknown): string {
  if (typeof output === "string") {
    return output.trim();
  }

  if (Array.isArray(output)) {
    const textParts = output.filter(
      (part): part is { type: "text"; text: string } =>
        typeof part === "object" &&
        part !== null &&
        "type" in part &&
        part.type === "text" &&
        "text" in part &&
        typeof part.text === "string"
    );

    if (textParts.length === 0 || textParts.length !== output.length) {
      return "";
    }

    return textParts.map((part) => part.text).join("\n").trim();
  }

  if (
    typeof output === "object" &&
    output !== null &&
    "content" in output &&
    typeof output.content === "string"
  ) {
    return output.content.trim();
  }

  return "";
}

export function hasActualUnifiedDiff(proposal: string): boolean {
  const lines = proposal.split(/\r?\n/);

  for (let i = 0; i < lines.length - 1; i++) {
    if (!/^--- (?:a\/.+|\/dev\/null)$/.test(lines[i].trim())) {
      continue;
    }

    if (!/^\+\+\+ (?:b\/.+|\/dev\/null)$/.test(lines[i + 1].trim())) {
      continue;
    }

    let hasHunk = false;
    let hasChangedLines = false;

    for (let j = i + 2; j < lines.length; j++) {
      const line = lines[j];

      if (/^--- (?:a\/.+|\/dev\/null)$/.test(line.trim())) {
        break;
      }

      if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@(?:.*)$/.test(line.trim())) {
        hasHunk = true;
        continue;
      }

      if (hasHunk && (line.startsWith("+") || line.startsWith("-"))) {
        hasChangedLines = true;
      }
    }

    if (hasHunk && hasChangedLines) {
      return true;
    }
  }

  return false;
}
/**
 * True when text contains unified-diff markers (git header, hunk header or a
 * "+++ " file header). Used so that malformed diffs are never mistaken for
 * "no changes proposed".
 */
export function containsDiffMarkers(proposal: string): boolean {
  return proposal
    .split(/\r?\n/)
    .some((line) =>
      /^diff --git /.test(line) ||
      /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line) ||
      /^\+\+\+ \S/.test(line)
    );
}

export interface OrchestratorOptions {
  resumeMode?: boolean;
  crashAfterScanner?: boolean;
  checkpointPath?: string;
}

export async function runNightwatch(
  options: OrchestratorOptions = {}
): Promise<void> {
  const resumeMode =
    options.resumeMode ?? process.argv.includes("--resume");

  const crashAfterScanner =
    options.crashAfterScanner ??
    process.argv.includes("--crash-after-scanner");

  const checkpointPath =
    options.checkpointPath ?? process.env.NIGHTWATCH_CHECKPOINT_PATH ?? "runs/recovery-state.json";

  await mkdir("runs", { recursive: true });

  let recovery: RecoveryState | undefined;

  if (resumeMode) {
    recovery = await loadRecoveryState(checkpointPath);

    if (recovery.checkpoint.phase === "finished") {
      throw new Error("Latest checkpoint is already finished. Start a new run.");
    }

    try {
      parseWorkflowInput(recovery.input);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);

      throw new Error(
        `Recovered checkpoint input is not safe to resume: ${reason} Start a new run.`
      );
    }

    console.log("\n♻️ Resuming NIGHTWATCH from saved checkpoint...");
    console.log("Previous run:", recovery.runId);
    console.log("Completed nodes:", recovery.checkpoint.completedNodeIds);
    console.log("Next nodes:", recovery.checkpoint.nextNodeIds);
  } else {
    console.log("\n🌙 NIGHTWATCH AI — Starting new Omega workflow...\n");
  }

  let workflowInput: string;
  let sourceContext: string;

  if (recovery) {
    workflowInput = recovery.input;
    sourceContext = parseWorkflowInput(recovery.input).sourceCode;
  } else {
    const sonarResult = await fetchSonarIssues();

    sourceContext =
      sonarResult.issues.length === 0
        ? ""
        : await collectTargetedSource(sonarResult.issues);

    workflowInput = buildWorkflowInput({
      sourceCode: sourceContext,
      sonarIssues: sonarResult.issues,
      sonarIssueCount: sonarResult.total
    });

    console.log(`🔎 SonarQube unresolved issues: ${sonarResult.total}`);
  }

  const runStartedAt = recovery?.startedAt ?? new Date().toISOString();
  let monitoringRunId = recovery?.runId ?? "pending";

  const observedEvents: Array<{
    event: string;
    nodeId?: string;
    details?: Record<string, unknown>;
  }> = [];

  const flushObservedEvents = async () => {
    const pending = observedEvents.splice(0);

    for (const observed of pending) {
      await appendRunLogEvent({
        event: observed.event,
        runId: monitoringRunId,
        ...(observed.details
          ? { details: observed.details }
          : observed.nodeId
            ? { details: { nodeId: observed.nodeId } }
            : {})
      });
    }
  };

  const startedEvent = {
    event: "workflow_started",
    details: { mode: resumeMode ? "resumed" : "new" }
  };

  if (recovery) {
    await appendRunLogEvent({ ...startedEvent, runId: monitoringRunId });
  } else {
    // A new run's real ID is only known at its first checkpoint. Buffer the
    // start event so it is logged under that ID, not a shared placeholder.
    observedEvents.push(startedEvent);
  }

  const provider = createProviderFromModel("groq:openai/gpt-oss-120b");
  const omega = createOmega({ providers: [provider] });

  const steps: AgentWorkflowStepResult[] = recovery?.steps ?? [];
  const checkpoints: AgentWorkflowCheckpoint[] =
    recovery?.checkpoints ?? [];

  let crashTriggered = false;

  const runner = new AgentWorkflowRunner({
    runtime: omega.runtime,
    durability: "sync",

    onEvent: (event) => {
      observedEvents.push({
        event: event.kind,
        ...(event.nodeId ? { nodeId: event.nodeId } : {})
      });

      if (event.kind === "workflow.step.finished" && event.step) {
        steps.push(event.step);
        console.log(`✅ Step completed: ${event.step.nodeId}`);
      }

      if (event.kind === "workflow.step.failed") {
        console.error(`❌ Step failed: ${event.nodeId}`, event.error);
      }
    },

    onCheckpoint: async (checkpoint, context) => {
      if (!checkpoints.some((item) => item.id === checkpoint.id)) {
        checkpoints.push(checkpoint);
      }

      const state: RecoveryState = {
        project: "NIGHTWATCH AI",
        runId: recovery?.runId ?? context.workflowRunId,
        startedAt: runStartedAt,
        input: workflowInput,
        checkpoint,
        steps: [...steps],
        checkpoints: [...checkpoints]
      };

      await saveRecoveryState(checkpointPath, state);
      monitoringRunId = recovery?.runId ?? context.workflowRunId;

      await flushObservedEvents();

      await appendRunLogEvent({
        event: "checkpoint_saved",
        runId: monitoringRunId,
        details: {
          phase: checkpoint.phase,
          completedNodeIds: checkpoint.completedNodeIds
        }
      });

      console.log(
        `💾 Checkpoint saved: ${checkpoint.phase} | ${checkpoint.completedNodeIds.join(", ")}`
      );

      if (
        crashAfterScanner &&
        !resumeMode &&
        !crashTriggered &&
        checkpoint.completedNodeIds.includes("scanner")
      ) {
        crashTriggered = true;

        console.log("\n⚡ INTENTIONAL CRASH AFTER SCANNER");
        console.log("Checkpoint safely persisted.");

        await appendRunLogEvent({
          event: "intentional_crash",
          runId: monitoringRunId,
          details: { exitCode: 91 }
        });

        process.exit(91);
      }
    }
  });

  const result = resumeMode && recovery
    ? await runner.resume(
        nightwatchWorkflow.workflow,
        { input: workflowInput },
        {
          checkpoint: recovery.checkpoint,
          previousSteps: recovery.steps,
          previousCheckpoints: recovery.checkpoints,
          runId: recovery.runId
        }
      )
    : await runner.run(
        nightwatchWorkflow.workflow,
        { input: workflowInput }
      );

  await flushObservedEvents();

  await appendRunLogEvent({
    event: "workflow_finished",
    runId: monitoringRunId,
    details: { status: result.status }
  });

  const fixerStep = result.steps.find((step) => step.nodeId === "fixer");
  const proposal = extractProposal(fixerStep?.output);
  const hasActionableProposal =
    hasActualUnifiedDiff(proposal) || containsDiffMarkers(proposal);

  const tirionReview =
    result.status === "succeeded" && hasActionableProposal
      ? await reviewTirionProposal({
          proposal,
          sourceContext
        })
      : null;

  await appendRunLogEvent({
    event: "tirion_review_completed",
    runId: monitoringRunId,
    details: { verdict: tirionReview?.verdict ?? "NOT_RUN" }
  });

  const approvalRequestedAt = new Date();

  let approval;

  if (result.status !== "succeeded") {
    approval = {
      status: "BLOCKED" as const,
      proposalHash: hashProposal(proposal),
      requestedAt: approvalRequestedAt.toISOString(),
      decidedAt: new Date().toISOString(),
      reason: "Workflow did not succeed."
    };
  } else if (!proposal.trim()) {
    approval = {
      status: "BLOCKED" as const,
      proposalHash: hashProposal(proposal),
      requestedAt: approvalRequestedAt.toISOString(),
      decidedAt: new Date().toISOString(),
      reason: "No valid proposal was generated."
    };
  } else if (!hasActionableProposal) {
    approval = {
      status: "NOT_REQUIRED" as const,
      proposalHash: hashProposal(proposal),
      requestedAt: approvalRequestedAt.toISOString(),
      decidedAt: new Date().toISOString(),
      reason: "No code changes proposed; no approval required."
    };
  } else if (tirionReview?.verdict === "APPROVE") {
    approval = await requestHumanApproval(proposal);
  } else {
    approval = {
      status: "BLOCKED" as const,
      proposalHash: hashProposal(proposal),
      requestedAt: approvalRequestedAt.toISOString(),
      decidedAt: new Date().toISOString(),
      reason: "Tirion did not approve the proposal."
    };
  }

  await appendRunLogEvent({
    event: "approval_decided",
    runId: monitoringRunId,
    details: { status: approval.status, patchApplied: false }
  });

  const finishedAt = new Date().toISOString();

  const evidence = {
    project: "NIGHTWATCH AI",
    mode: resumeMode ? "resumed" : "new",
    runId: monitoringRunId,
    startedAt: runStartedAt,
    finishedAt,
    workflowResult: result,
    tirionReview,
    approval,
    humanApprovalRequired: hasActionableProposal,
    patchApplied: false,
    patchApplicationAvailable: false
  };

  const logName = `runs/${finishedAt.replace(/[:.]/g, "-")}.json`;

  await writeFile(logName, JSON.stringify(evidence, null, 2), "utf8");

  await appendRunLogEvent({
    event: "evidence_written",
    runId: monitoringRunId,
    details: { file: logName }
  });

  console.log("\n📋 WORKFLOW RESULT");
  console.log("Status:", result.status);
  console.log("Steps:", result.steps.map((step) => step.nodeId));
  console.log("Evidence:", logName);
  console.log("Actionable diff:", hasActionableProposal ? "YES" : "NO");
  console.log("Tirion verdict:", tirionReview?.verdict ?? "NOT RUN");
  console.log("Human approval:", approval.status);
  console.log("Approval reason:", approval.reason ?? "Exact confirmation received.");
  console.log("Patch applied: NO (application is not implemented)");
  console.log("Recovery state:", checkpointPath);

  if (
    result.status !== "succeeded" ||
    (approval.status !== "APPROVED" &&
      approval.status !== "NOT_REQUIRED")
  ) {
    // In a non-interactive (continuous) run, a successful workflow whose
    // actionable proposal is awaiting human review is an expected outcome,
    // reported with its own exit code. Real failures still exit 1.
    const awaitingReview =
      isNonInteractive() &&
      result.status === "succeeded" &&
      hasActionableProposal &&
      approval.status === "BLOCKED";

    process.exitCode = awaitingReview ? EXIT_BLOCKED_PENDING_REVIEW : 1;
  }
}
