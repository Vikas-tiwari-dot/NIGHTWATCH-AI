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

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isCheckpoint(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;

  const checkpoint = value as Record<string, unknown>;

  return (
    typeof checkpoint.id === "string" &&
    checkpoint.id !== "" &&
    typeof checkpoint.phase === "string" &&
    isStringArray(checkpoint.completedNodeIds) &&
    isStringArray(checkpoint.nextNodeIds)
  );
}

/** Throws unless data has the exact shape of a saved RecoveryState. */
export function assertRecoveryState(
  data: unknown
): asserts data is RecoveryState {
  const fail = (reason: string): never => {
    throw new Error(`Invalid or incomplete recovery state: ${reason}.`);
  };

  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return fail("not an object");
  }

  const state = data as Record<string, unknown>;

  if (typeof state.project !== "string") fail("'project' must be a string");
  if (typeof state.runId !== "string" || state.runId === "") {
    fail("'runId' must be a non-empty string");
  }
  if (
    typeof state.startedAt !== "string" ||
    Number.isNaN(Date.parse(state.startedAt))
  ) {
    fail("'startedAt' must be an ISO date string");
  }
  if (typeof state.input !== "string") fail("'input' must be a string");
  if (!isCheckpoint(state.checkpoint)) fail("'checkpoint' is malformed");
  if (!Array.isArray(state.steps)) fail("'steps' must be an array");
  if (
    !Array.isArray(state.checkpoints) ||
    !state.checkpoints.every(isCheckpoint)
  ) {
    fail("'checkpoints' must be an array of checkpoints");
  }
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

  assertRecoveryState(data);

  return data as RecoveryState;
}
