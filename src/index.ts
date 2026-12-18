import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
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
import {
  loadRecoveryState,
  saveRecoveryState,
  type RecoveryState
} from "./recovery/checkpoint-store.js";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

if (!process.env.GROQ_API_KEY) {
  throw new Error("GROQ_API_KEY missing. Configure it in .env");
}

const checkpointPath = "runs/recovery-state.json";
const resumeMode = process.argv.includes("--resume");
const crashAfterScanner = process.argv.includes("--crash-after-scanner");

async function collectSourceFiles(directory = "src"): Promise<string> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = `${directory}/${entry.name}`;

    if (entry.isDirectory()) {
      files.push(await collectSourceFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      const content = await readFile(fullPath, "utf8");
      files.push(`\\n--- FILE: ${fullPath} ---\\n${content}`);
    }
  }

  return files.join("\\n");
}

async function main() {
  await mkdir("runs", { recursive: true });

  let recovery: RecoveryState | undefined;

  if (resumeMode) {
    if (!existsSync(checkpointPath)) {
      throw new Error("No saved checkpoint found. Run without --resume first.");
    }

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
  const checkpoints: AgentWorkflowCheckpoint[] = recovery?.checkpoints ?? [];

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
  const fixerOutput = fixerStep?.output as { content?: unknown } | undefined;
  const proposal =
    typeof fixerOutput?.content === "string" ? fixerOutput.content : "";

  const tirionReview = result.status === "succeeded"
    ? await reviewTirionProposal({
        proposal,
        sourceContext: workflowInput
      })
    : null;

  const finishedAt = new Date().toISOString();

  const evidence = {
    project: "NIGHTWATCH AI",
    mode: resumeMode ? "resumed" : "new",
    startedAt: runStartedAt,
    finishedAt,
    workflowResult: result,
    tirionReview,
    humanApprovalRequired: true,
    patchApplied: false
  };

  const logName = `runs/${finishedAt.replace(/[:.]/g, "-")}.json`;

  await writeFile(logName, JSON.stringify(evidence, null, 2), "utf8");

  console.log("\n📋 WORKFLOW RESULT");
  console.log("Status:", result.status);
  console.log("Steps:", result.steps.map((step) => step.nodeId));
  console.log("Evidence:", logName);
  console.log("Tirion verdict:", tirionReview?.verdict ?? "NOT RUN");
  console.log("Human approval required: YES");
  console.log("Patch applied: NO");
  console.log("Recovery state:", checkpointPath);

  if (result.status !== "succeeded") {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("\n❌ NIGHTWATCH failed:", error);
  process.exitCode = 1;
});
