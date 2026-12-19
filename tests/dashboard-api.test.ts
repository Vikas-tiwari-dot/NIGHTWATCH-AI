import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createDashboardServer } from "../src/dashboard-api.js";

const servers: Server[] = [];
const directories: string[] = [];

async function setup() {
  const runsDir = await mkdtemp(path.join(tmpdir(), "nightwatch-api-"));
  directories.push(runsDir);

  const server = createDashboardServer({ runsDir });
  servers.push(server);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;

  return {
    runsDir,
    get: (route: string) => fetch(`${base}${route}`),
    request: (route: string, method: string) =>
      fetch(`${base}${route}`, { method })
  };
}

async function save(dir: string, name: string, data: unknown) {
  await writeFile(path.join(dir, name), JSON.stringify(data), "utf8");
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server =>
    new Promise<void>(resolve => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
    })
  ));

  await Promise.all(directories.splice(0).map(dir =>
    rm(dir, { recursive: true, force: true })
  ));
});

describe("Dashboard API", () => {
  it("serves health with no-store headers", async () => {
    const api = await setup();
    const response = await api.get("/api/health");

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      status: "ok",
      mode: "read-only"
    });
  });

  it("rejects non-GET methods", async () => {
    const api = await setup();
    const response = await api.request("/api/health", "POST");

    expect(response.status).toBe(405);
    expect(await response.json()).toEqual({
      error: "Read-only API: GET requests only"
    });
  });

  it("returns 404 for unknown routes and invalid run IDs", async () => {
    const api = await setup();

    for (const route of ["/api/unknown", "/api/runs/not-valid"]) {
      const response = await api.get(route);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Not found" });
    }
  });

  it("handles empty run and recovery evidence", async () => {
    const api = await setup();

    const runs = await api.get("/api/runs");
    expect((await runs.json()).runs).toEqual([]);

    for (const route of ["/api/agents", "/api/sonar", "/api/tirion"]) {
      expect(await (await api.get(route)).json()).toEqual({
        available: false,
        message: "No saved runs"
      });
    }

    expect(await (await api.get("/api/recovery")).json()).toEqual({
      available: false
    });
  });

  it("lists and normalizes legacy and workflow runs", async () => {
    const api = await setup();

    await save(api.runsDir, "2026-12-18T10-00-00Z.json", {
      status: "completed",
      runId: "2026-12-18T10:00:00.000Z",
      steps: [{}, { nodeId: "scanner", status: "completed" }]
    });

    await save(api.runsDir, "2026-12-19T10-00-00Z.json", {
      project: "Test project",
      mode: "integration",
      startedAt: "2026-12-19T10:00:00.000Z",
      finishedAt: "2026-12-19T10:05:00.000Z",
      workflowResult: {
        status: "succeeded",
        steps: [{ nodeId: "fixer", status: "completed" }]
      },
      input: { sonarIssueCount: 3 },
      tirionReview: { verdict: "APPROVE" },
      approval: { status: "REJECTED" },
      humanApprovalRequired: false,
      patchApplied: false
    });

    await writeFile(path.join(api.runsDir, "2026-12-17Tbad.json"), "{");
    await save(api.runsDir, "not-a-run.json", { status: "ignored" });
    await save(api.runsDir, "2026-12-16T10-00-00Z.json", { ignored: true });

    const body = await (await api.get("/api/runs")).json();

    expect(body.runs).toHaveLength(2);
    expect(body.runs[0]).toMatchObject({
      project: "Test project",
      mode: "integration",
      status: "succeeded",
      tirionVerdict: "APPROVE",
      approvalStatus: "REJECTED",
      humanApprovalRequired: false,
      issueCount: 3
    });
    expect(body.runs[1]).toMatchObject({
      project: "NIGHTWATCH AI",
      mode: "legacy",
      startedAt: "2026-12-18T10:00:00.000Z",
      steps: [
        { nodeId: "unknown", status: "completed" },
        { nodeId: "scanner", status: "completed" }
      ]
    });
  });

  it("returns run detail and handles missing or malformed run files", async () => {
    const api = await setup();
    const id = "2026-12-19T11-00-00Z";

    await save(api.runsDir, `${id}.json`, {
      status: "completed",
      steps: [{ nodeId: "scanner" }]
    });

    const response = await api.get(`/api/runs/${id}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id,
      status: "completed",
      steps: [{ nodeId: "scanner", status: "completed" }]
    });

    expect((await api.get("/api/runs/2026-12-19T12-00-00Z")).status).toBe(404);

    await writeFile(path.join(api.runsDir, `${id}.json`), "{");
    expect((await api.get(`/api/runs/${id}`)).status).toBe(404);
  });

  it("returns scanner and fixer agent information", async () => {
    const api = await setup();
    const id = "2026-12-19T13-00-00Z";

    await save(api.runsDir, `${id}.json`, {
      workflowResult: {
        status: "succeeded",
        steps: [
          { nodeId: "input", status: "completed" },
          { nodeId: "scanner", status: "completed", output: { content: "scan" } },
          { nodeId: "fixer", status: "skipped" }
        ]
      }
    });

    expect(await (await api.get("/api/agents")).json()).toEqual({
      runId: id,
      agents: [
        { id: "scanner", status: "completed", output: "scan" },
        { id: "fixer", status: "skipped", output: null }
      ]
    });
  });

  it("returns historical Sonar issues and matching recovery evidence", async () => {
    const api = await setup();
    const id = "2026-12-19T14-00-00Z";
    const startedAt = "2026-12-19T14:00:00.000Z";

    await save(api.runsDir, `${id}.json`, {
      startedAt,
      workflowResult: { status: "succeeded", steps: [] }
    });

    await save(api.runsDir, "recovery-state.json", {
      runId: "recovered-run",
      startedAt,
      input: JSON.stringify({
        sonarIssueCount: 2,
        sonarIssues: [{
          rule: "typescript:S123",
          severity: "MAJOR",
          status: "OPEN",
          message: "Example issue",
          component: "src/example.ts",
          line: 12,
          type: "BUG"
        }]
      }),
      checkpoint: {
        phase: "finished",
        completedNodeIds: ["input", "scanner"],
        nextNodeIds: []
      }
    });

    expect(await (await api.get("/api/sonar")).json()).toMatchObject({
      runId: id,
      historical: true,
      issueCount: 2,
      issues: [{
        rule: "typescript:S123",
        severity: "MAJOR",
        line: 12
      }]
    });

    expect(await (await api.get("/api/recovery")).json()).toEqual({
      available: true,
      runId: "recovered-run",
      startedAt,
      phase: "finished",
      completedNodeIds: ["input", "scanner"],
      nextNodeIds: [],
      sonarIssueCount: 2
    });
  });

  it("handles object-form recovery input and issue-array fallback", async () => {
    const api = await setup();
    const id = "2026-12-19T15-00-00Z";
    const startedAt = "2026-12-19T15:00:00.000Z";

    await save(api.runsDir, `${id}.json`, {
      startedAt,
      workflowResult: { status: "succeeded", steps: [] }
    });
    await save(api.runsDir, "recovery-state.json", {
      startedAt,
      input: { sonarIssues: [{ rule: "one" }, { rule: "two" }] },
      checkpoint: { phase: "finished" }
    });

    expect(await (await api.get("/api/sonar")).json()).toMatchObject({
      issueCount: 2
    });
    expect(await (await api.get("/api/recovery")).json()).toMatchObject({
      sonarIssueCount: 2,
      completedNodeIds: [],
      nextNodeIds: []
    });
  });

  it("handles malformed recovery input and unmatched recovery state", async () => {
    const api = await setup();
    const id = "2026-12-19T16-00-00Z";

    await save(api.runsDir, `${id}.json`, {
      startedAt: "different-start",
      workflowResult: { status: "succeeded", steps: [] }
    });
    await save(api.runsDir, "recovery-state.json", {
      startedAt: "not-the-same-run",
      input: "not-json",
      checkpoint: {}
    });

    expect(await (await api.get("/api/sonar")).json()).toMatchObject({
      issueCount: null,
      issues: []
    });
    expect(await (await api.get("/api/recovery")).json()).toMatchObject({
      available: true,
      phase: "unknown",
      sonarIssueCount: null
    });
  });

  it("returns populated Tirion review details", async () => {
    const api = await setup();
    const id = "2026-12-19T17-00-00Z";

    await save(api.runsDir, `${id}.json`, {
      workflowResult: { status: "succeeded", steps: [] },
      tirionReview: {
        verdict: "REJECT",
        findings: ["finding"],
        false_positives: ["false positive"],
        safety_concerns: ["safety"],
        recommendation: "Do not apply",
        humanApprovalRequired: true,
        error: "review warning"
      },
      patchApplied: false
    });

    expect(await (await api.get("/api/tirion")).json()).toMatchObject({
      runId: id,
      verdict: "REJECT",
      findings: ["finding"],
      falsePositives: ["false positive"],
      safetyConcerns: ["safety"],
      recommendation: "Do not apply",
      humanApprovalRequired: true,
      error: "review warning",
      patchApplied: false
    });
  });

  it("uses safe defaults when Tirion review is missing", async () => {
    const api = await setup();
    const id = "2026-12-19T18-00-00Z";

    await save(api.runsDir, `${id}.json`, {
      workflowResult: { status: "succeeded", steps: [] }
    });

    expect(await (await api.get("/api/tirion")).json()).toMatchObject({
      runId: id,
      verdict: null,
      findings: [],
      falsePositives: [],
      safetyConcerns: [],
      recommendation: null,
      humanApprovalRequired: true,
      error: null,
      patchApplied: false
    });
  });

  it("returns HTTP 500 when the runs directory is unavailable", async () => {
    const api = await setup();
    await rm(api.runsDir, { recursive: true, force: true });

    const response = await api.get("/api/runs");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: "Unable to read local evidence"
    });
  });


  it("handles malformed JSON in matching recovery evidence", async () => {
    const api = await setup();
    const id = "2026-12-20T00-00-00Z";
    const startedAt = "2026-12-20T00:00:00.000Z";

    await save(api.runsDir, `${id}.json`, {
      startedAt,
      workflowResult: { status: "succeeded", steps: [] }
    });

    await save(api.runsDir, "recovery-state.json", {
      startedAt,
      input: "{invalid-json",
      checkpoint: { phase: "finished" }
    });

    const response = await api.get("/api/sonar");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      issueCount: null,
      issues: []
    });
  });

});
