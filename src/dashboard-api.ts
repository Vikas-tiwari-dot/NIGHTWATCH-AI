import { createServer } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const PORT = Number(process.env.DASHBOARD_PORT ?? 4174);
const RUNS_DIR = path.resolve("runs");

async function readJson(file: string): Promise<Record<string, any> | null> {
  try {
    return JSON.parse(await readFile(path.join(RUNS_DIR, file), "utf8"));
  } catch {
    return null;
  }
}

function getInputIssueCount(inputValue: unknown): number | null {
  try {
    const input =
      typeof inputValue === "string" ? JSON.parse(inputValue) : inputValue;

    if (typeof input?.sonarIssueCount === "number") {
      return input.sonarIssueCount;
    }

    if (Array.isArray(input?.sonarIssues)) {
      return input.sonarIssues.length;
    }
  } catch {}

  return null;
}

function normalizeRun(
  file: string,
  data: Record<string, any>,
  recoveryIssueCount: number | null = null
) {
  const workflow = data.workflowResult;
  const steps = workflow?.steps ?? data.steps ?? [];

  const issueCount =
    getInputIssueCount(data.input) ?? recoveryIssueCount;

  return {
    id: file.replace(/\.json$/, ""),
    file,
    project: data.project ?? "NIGHTWATCH AI",
    mode: data.mode ?? "legacy",
    startedAt: data.startedAt ?? data.runId ?? null,
    finishedAt: data.finishedAt ?? null,
    status: workflow?.status ?? data.status ?? "unknown",
    steps: steps.map((step: any) => ({
      nodeId: step.nodeId ?? "unknown",
      status: step.status ?? "completed"
    })),
    tirionVerdict: data.tirionReview?.verdict ?? null,
    approvalStatus: data.approval?.status ?? null,
    humanApprovalRequired: data.humanApprovalRequired ?? true,
    patchApplied: data.patchApplied ?? false,
    issueCount
  };
}

async function getRecoveryEvidence() {
  const data = await readJson("recovery-state.json");

  if (!data) return null;

  return {
    data,
    issueCount: getInputIssueCount(data.input)
  };
}

async function getRuns() {
  const files = await readdir(RUNS_DIR);
  const recovery = await getRecoveryEvidence();
  const runs = [];

  for (const file of files) {
    if (!/^\d{4}-\d{2}-\d{2}T.*\.json$/.test(file)) continue;

    const data = await readJson(file);
    if (!data) continue;
    if (!data.workflowResult && !data.status) continue;

    const recoveryMatchesRun =
      recovery?.data.checkpoint?.phase === "finished" &&
      recovery.data.startedAt === data.startedAt;

    runs.push(
      normalizeRun(
        file,
        data,
        recoveryMatchesRun ? recovery.issueCount : null
      )
    );
  }

  return runs.sort((a, b) =>
    (b.finishedAt ?? b.startedAt ?? "").localeCompare(
      a.finishedAt ?? a.startedAt ?? ""
    )
  );
}

async function handler(url: string) {
  if (url === "/api/health") {
    return { status: "ok", mode: "read-only" };
  }


  if (url === "/api/agents" || url === "/api/sonar" || url === "/api/tirion") {
    const runs = await getRuns();
    const latest = runs[0];
    if (!latest) return { available: false, message: "No saved runs" };

    const data = await readJson(`${latest.id}.json`);
    if (!data) return { available: false };

    const steps = data.workflowResult?.steps ?? [];
    const recovery = await getRecoveryEvidence();
    const recoveryMatches =
      recovery?.data.checkpoint?.phase === "finished" &&
      recovery.data.startedAt === data.startedAt;

    let input: any = recoveryMatches ? recovery.data.input : null;
    if (typeof input === "string") {
      try { input = JSON.parse(input); } catch { input = null; }
    }

    if (url === "/api/agents") {
      return {
        runId: latest.id,
        agents: steps
          .filter((step: any) => ["scanner", "fixer"].includes(step.nodeId))
          .map((step: any) => ({
            id: step.nodeId,
            status: step.status,
            output: step.output?.content ?? null
          }))
      };
    }

    if (url === "/api/sonar") {
      return {
        runId: latest.id,
        historical: true,
        issueCount: input?.sonarIssueCount ?? input?.sonarIssues?.length ?? null,
        issues: (input?.sonarIssues ?? []).map((issue: any) => ({
          rule: issue.rule,
          severity: issue.severity,
          status: issue.status,
          message: issue.message,
          component: issue.component,
          line: issue.line,
          type: issue.type
        }))
      };
    }

    const review = data.tirionReview ?? {};
    return {
      runId: latest.id,
      verdict: review.verdict ?? null,
      findings: review.findings ?? [],
      falsePositives: review.false_positives ?? [],
      safetyConcerns: review.safety_concerns ?? [],
      recommendation: review.recommendation ?? null,
      humanApprovalRequired: review.humanApprovalRequired ?? true,
      error: review.error ?? null,
      patchApplied: data.patchApplied ?? false
    };
  }

  if (url === "/api/runs") {
    return { runs: await getRuns() };
  }

  if (url.startsWith("/api/runs/")) {
    const id = decodeURIComponent(url.slice("/api/runs/".length));

    if (!/^\d{4}-\d{2}-\d{2}T.*$/.test(id)) {
      return null;
    }

    const data = await readJson(`${id}.json`);
    if (!data) return null;

    const recovery = await getRecoveryEvidence();
    const recoveryMatchesRun =
      recovery?.data.checkpoint?.phase === "finished" &&
      recovery.data.startedAt === data.startedAt;

    return normalizeRun(
      `${id}.json`,
      data,
      recoveryMatchesRun ? recovery.issueCount : null
    );
  }

  if (url === "/api/recovery") {
    const recovery = await getRecoveryEvidence();
    if (!recovery) return { available: false };

    const data = recovery.data;

    return {
      available: true,
      runId: data.runId ?? null,
      startedAt: data.startedAt ?? null,
      phase: data.checkpoint?.phase ?? "unknown",
      completedNodeIds: data.checkpoint?.completedNodeIds ?? [],
      nextNodeIds: data.checkpoint?.nextNodeIds ?? [],
      sonarIssueCount: recovery.issueCount
    };
  }

  return null;
}

const server = createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.writeHead(405);
    res.end(JSON.stringify({ error: "Read-only API: GET requests only" }));
    return;
  }

  try {
    const result = await handler(
      new URL(req.url ?? "/", "http://localhost").pathname
    );

    if (result === null) {
      res.writeHead(404);
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    res.writeHead(200);
    res.end(JSON.stringify(result));
  } catch {
    res.writeHead(500);
    res.end(JSON.stringify({ error: "Unable to read local evidence" }));
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`NIGHTWATCH read-only dashboard API: http://127.0.0.1:${PORT}`);
});
