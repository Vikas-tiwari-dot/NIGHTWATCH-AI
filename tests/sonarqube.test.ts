import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_SONAR_PAGES,
  SONAR_PAGE_SIZE,
  fetchSonarIssues
} from "../src/services/sonarqube.js";

const makeIssue = (id: number, extra: Record<string, unknown> = {}) => ({
  key: `issue-${id}`,
  rule: "typescript:S1234",
  severity: "MAJOR",
  type: "BUG",
  component: "project:src/file.ts",
  line: id,
  message: `Issue ${id}`,
  ...extra
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });

const pageOf = (url: unknown) =>
  Number(new URL(String(url)).searchParams.get("p"));

describe("SonarQube service", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("fetches unresolved issues successfully", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    const mockResponse = {
      total: 1,
      issues: [
        {
          key: "issue-1",
          rule: "typescript:S1234",
          severity: "MAJOR",
          type: "BUG",
          component: "project:file.ts",
          line: 10,
          message: "Example issue"
        }
      ]
    };

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(mockResponse), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );

    vi.stubGlobal("fetch", mockFetch);

    const result = await fetchSonarIssues();

    expect(result.total).toBe(1);
    expect(result.issues[0].message).toBe("Example issue");
    expect(mockFetch).toHaveBeenCalledOnce();

    const request = mockFetch.mock.calls[0][0] as string;
    expect(request).toContain("Vikas-tiwari-dot_NIGHTWATCH-AI");
  });

  it("rejects when SONAR_TOKEN is missing", async () => {
    vi.stubEnv("SONAR_TOKEN", "");

    await expect(fetchSonarIssues()).rejects.toThrow(
      "SONAR_TOKEN is not configured."
    );
  });

  it("handles API authorization failures", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 }))
    );

    await expect(fetchSonarIssues()).rejects.toThrow(
      "SonarQube API failed: HTTP 403"
    );
  });
});

describe("SonarQube pagination", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("retrieves every page until all issues are collected", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    const all = Array.from({ length: 150 }, (_, index) => makeIssue(index + 1));
    const mockFetch = vi.fn(async (url: unknown) => {
      const page = pageOf(url);
      return jsonResponse({
        total: 150,
        issues: all.slice((page - 1) * SONAR_PAGE_SIZE, page * SONAR_PAGE_SIZE)
      });
    });

    vi.stubGlobal("fetch", mockFetch);

    const result = await fetchSonarIssues();

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.total).toBe(150);
    expect(result.issues).toHaveLength(150);
    expect(result.issues[0].key).toBe("issue-1");
    expect(result.issues[149].key).toBe("issue-150");

    const first = new URL(String(mockFetch.mock.calls[0][0]));
    const second = new URL(String(mockFetch.mock.calls[1][0]));

    expect(first.searchParams.get("p")).toBe("1");
    expect(second.searchParams.get("p")).toBe("2");
    expect(first.searchParams.get("ps")).toBe(String(SONAR_PAGE_SIZE));
    expect(first.searchParams.get("resolved")).toBe("false");
  });

  it("returns immediately when there are no issues", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    const mockFetch = vi.fn(async () => jsonResponse({ total: 0, issues: [] }));
    vi.stubGlobal("fetch", mockFetch);

    await expect(fetchSonarIssues()).resolves.toEqual({ total: 0, issues: [] });
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it("keeps only the fields NIGHTWATCH uses, including text ranges", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          total: 1,
          issues: [
            makeIssue(1, {
              textRange: { startLine: 3, endLine: 5, startOffset: 0, endOffset: 9 },
              flows: [{ locations: new Array(50).fill({ msg: "x" }) }],
              tags: ["a", "b"]
            })
          ]
        })
      )
    );

    const result = await fetchSonarIssues();

    expect(result.issues[0]).toEqual({
      key: "issue-1",
      rule: "typescript:S1234",
      severity: "MAJOR",
      type: "BUG",
      component: "project:src/file.ts",
      line: 1,
      textRange: { startLine: 3, endLine: 5 },
      message: "Issue 1"
    });
  });

  it("tolerates issues without severity, type, message or line", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          total: 1,
          issues: [{ key: "k", rule: "r", component: "c" }]
        })
      )
    );

    const result = await fetchSonarIssues();

    expect(result.issues[0]).toEqual({
      key: "k",
      rule: "r",
      severity: "",
      type: "",
      component: "c",
      message: ""
    });
  });

  it("deduplicates issues that appear on more than one page", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    const pages = [
      { total: 3, issues: [makeIssue(1), makeIssue(2)] },
      { total: 3, issues: [makeIssue(2), makeIssue(3)] }
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => jsonResponse(pages[pageOf(url) - 1]))
    );

    const result = await fetchSonarIssues();

    expect(result.issues.map((issue) => issue.key)).toEqual([
      "issue-1",
      "issue-2",
      "issue-3"
    ]);
    expect(result.total).toBe(3);
  });

  it("fails instead of returning partial results when a page comes back empty", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    const mockFetch = vi.fn(async (url: unknown) =>
      jsonResponse(
        pageOf(url) === 1
          ? { total: 5, issues: [makeIssue(1), makeIssue(2)] }
          : { total: 5, issues: [] }
      )
    );

    vi.stubGlobal("fetch", mockFetch);

    await expect(fetchSonarIssues()).rejects.toThrow(
      /reported 5 unresolved issues but returned an empty page after 2.*partial results/
    );
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("fails clearly when the hard page limit is reached", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    const total = SONAR_PAGE_SIZE * MAX_SONAR_PAGES + 50;
    const mockFetch = vi.fn(async (url: unknown) => {
      const page = pageOf(url);
      return jsonResponse({
        total,
        issues: Array.from({ length: SONAR_PAGE_SIZE }, (_, index) =>
          makeIssue((page - 1) * SONAR_PAGE_SIZE + index + 1)
        )
      });
    });

    vi.stubGlobal("fetch", mockFetch);

    await expect(fetchSonarIssues()).rejects.toThrow(
      new RegExp(
        `reported ${total} unresolved issues but only ${
          SONAR_PAGE_SIZE * MAX_SONAR_PAGES
        } could be retrieved within the ${MAX_SONAR_PAGES}-page limit`
      )
    );
    expect(mockFetch).toHaveBeenCalledTimes(MAX_SONAR_PAGES);
  });

  it("fails when a later page returns an HTTP error", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) =>
        pageOf(url) === 1
          ? jsonResponse({
              total: 150,
              issues: Array.from({ length: SONAR_PAGE_SIZE }, (_, i) =>
                makeIssue(i + 1)
              )
            })
          : new Response("Server error", { status: 500 })
      )
    );

    await expect(fetchSonarIssues()).rejects.toThrow(
      "SonarQube API failed: HTTP 500"
    );
  });

  it.each([
    ["a null body", null],
    ["a missing total", { issues: [] }],
    ["a non-integer total", { total: 1.5, issues: [] }],
    ["a negative total", { total: -1, issues: [] }],
    ["a non-array issues field", { total: 0, issues: {} }]
  ])("rejects an unexpected response: %s", async (_name, body) => {
    vi.stubEnv("SONAR_TOKEN", "test-token");
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(body)));

    await expect(fetchSonarIssues()).rejects.toThrow(
      "SonarQube API returned an unexpected response."
    );
  });

  it.each([
    ["a null issue", null, /malformed issue/],
    ["an issue without a key", { rule: "r", component: "c" }, /'key'/],
    ["an issue without a component", { key: "k", rule: "r" }, /'component'/],
    ["an invalid line", makeIssue(1, { line: 0 }), /invalid line number/],
    ["a null text range", makeIssue(1, { textRange: null }), /invalid text range/],
    [
      "an inverted text range",
      makeIssue(1, { textRange: { startLine: 9, endLine: 2 } }),
      /invalid text range/
    ]
  ])("rejects a malformed issue: %s", async (_name, issue, message) => {
    vi.stubEnv("SONAR_TOKEN", "test-token");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ total: 1, issues: [issue] }))
    );

    await expect(fetchSonarIssues()).rejects.toThrow(message);
  });

  it("fails closed when the reported total changes between pages", async () => {
    vi.stubEnv("SONAR_TOKEN", "test-token");

    const mockFetch = vi.fn(async (url: unknown) =>
      jsonResponse(
        pageOf(url) === 1
          ? {
              total: 250,
              issues: Array.from({ length: SONAR_PAGE_SIZE }, (_, i) => makeIssue(i + 1))
            }
          : { total: 150, issues: Array.from({ length: 50 }, (_, i) => makeIssue(500 + i)) }
      )
    );

    vi.stubGlobal("fetch", mockFetch);

    await expect(fetchSonarIssues()).rejects.toThrow(
      /issue count changed during pagination \(250 -> 150\)/
    );
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
