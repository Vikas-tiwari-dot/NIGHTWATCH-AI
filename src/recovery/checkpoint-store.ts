import { readFile, rename, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";

import type {
  AgentWorkflowCheckpoint,
  AgentWorkflowStepResult
} from "@future-agi/omega-core/workflow";

export interface RecoveryState {
  project: string;
  runId: string;
  startedAt: string;
  input: string;
  checkpoint: AgentWorkflowCheckpoint;
  steps: AgentWorkflowStepResult[];
  checkpoints: AgentWorkflowCheckpoint[];
}

export async function saveRecoveryState(
  filePath: string,
  state: RecoveryState
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });

  const temporaryPath = `${filePath}.tmp`;

  await writeFile(
    temporaryPath,
    JSON.stringify(state, null, 2),
    "utf8"
  );

  await rename(temporaryPath, filePath);
}

export async function loadRecoveryState(
  filePath: string
): Promise<RecoveryState> {
  const raw = await readFile(filePath, "utf8");
  const data: unknown = JSON.parse(raw);

  if (
    typeof data !== "object" ||
    data === null ||
    !("checkpoint" in data) ||
    !("steps" in data) ||
    !("checkpoints" in data) ||
    !("input" in data) ||
    !("runId" in data)
  ) {
    throw new Error("Invalid or incomplete recovery state.");
  }

  return data as RecoveryState;
}
