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
import { hashProposal, requestHumanApproval } from "./services/approval.js";
import { collectSourceFiles } from "./services/source-collector.js";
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
    options.checkpointPath ?? "runs/recovery-state.json";

  await mkdir("runs", { recursive: true });

  let recovery: RecoveryState | undefined;

  if (resumeMode) {
    recovery = await loadRecoveryState(checkpointPath);

    if (recovery.checkpoint.phase === "finished") {
      throw new Error("Latest checkpoint is already finished. Start a new run.");
    }

    console.log("\n♻️ Resuming NIGHTWATCH from saved checkpoint...");
    console.log("Previous run:", recovery.runId);
    console.log("Completed nodes:", recovery.checkpoint.completedNodeIds);
    console.log("Next nodes:", recovery.checkpoint.nextNodeIds);
  } else {
    console.log("\n🌙 NIGHTWATCH AI — Starting new Omega workflow...\n");
  }

  let workflowInput: string;

  if (recovery) {
    workflowInput = recovery.input;
  } else {
    const sonarResult = await fetchSonarIssues();

    workflowInput = JSON.stringify({
      sourceCode: await collectSourceFiles(),
      sonarIssues: sonarResult.issues,
      sonarIssueCount: sonarResult.total
    });

    console.log(`🔎 SonarQube unresolved issues: ${sonarResult.total}`);
  }

  const runStartedAt = recovery?.startedAt ?? new Date().toISOString();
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

  const fixerStep = result.steps.find((step) => step.nodeId === "fixer");
  const proposal = extractProposal(fixerStep?.output);

  const tirionReview = result.status === "succeeded"
    ? await reviewTirionProposal({
        proposal,
        sourceContext: workflowInput
      })
    : null;

  const approvalRequestedAt = new Date();

  let approval;

  if (
    result.status === "succeeded" &&
    proposal.trim() &&
    tirionReview?.verdict === "APPROVE"
  ) {
    approval = await requestHumanApproval(proposal);
  } else {
    const reason =
      result.status !== "succeeded"
        ? "Workflow did not succeed."
        : !proposal.trim()
          ? "No valid proposal was generated."
          : "Tirion did not approve the proposal.";

    approval = {
      status: "BLOCKED" as const,
      proposalHash: hashProposal(proposal),
      requestedAt: approvalRequestedAt.toISOString(),
      decidedAt: new Date().toISOString(),
      reason
    };
  }

  const finishedAt = new Date().toISOString();

  const evidence = {
    project: "NIGHTWATCH AI",
    mode: resumeMode ? "resumed" : "new",
    startedAt: runStartedAt,
    finishedAt,
    workflowResult: result,
    tirionReview,
    approval,
    humanApprovalRequired: true,
    patchApplied: false,
    patchApplicationAvailable: false
  };

  const logName = `runs/${finishedAt.replace(/[:.]/g, "-")}.json`;

  await writeFile(logName, JSON.stringify(evidence, null, 2), "utf8");

  console.log("\n📋 WORKFLOW RESULT");
  console.log("Status:", result.status);
  console.log("Steps:", result.steps.map((step) => step.nodeId));
  console.log("Evidence:", logName);
  console.log("Tirion verdict:", tirionReview?.verdict ?? "NOT RUN");
  console.log("Human approval:", approval.status);
  console.log("Approval reason:", approval.reason ?? "Exact confirmation received.");
  console.log("Patch applied: NO (application is not implemented)");
  console.log("Recovery state:", checkpointPath);

  if (result.status !== "succeeded" || approval.status !== "APPROVED") {
    process.exitCode = 1;
  }
}
