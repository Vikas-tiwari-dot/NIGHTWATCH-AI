import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

export interface RunLogEvent {
  event: string;
  runId?: string;
  timestamp?: string;
  details?: Record<string, unknown>;
}

export async function appendRunLogEvent(
  entry: RunLogEvent,
  filePath = "runs/monitoring.jsonl"
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });

  const record = {
    ...entry,
    timestamp: entry.timestamp ?? new Date().toISOString()
  };

  await appendFile(filePath, `${JSON.stringify(record)}\n`, {
    encoding: "utf8",
    flag: "a"
  });
}
