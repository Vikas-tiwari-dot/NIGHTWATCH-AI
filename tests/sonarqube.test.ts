import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSonarIssues } from "../src/services/sonarqube.js";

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
