import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execFileAsync: vi.fn(),
  mkdtemp: vi.fn(),
  readFile: vi.fn(),
  rm: vi.fn(),
  writeFile: vi.fn()
}));

vi.mock("node:child_process", () => ({
  execFile: vi.fn()
}));

vi.mock("node:util", () => ({
  promisify: () => mocks.execFileAsync
}));

vi.mock("node:fs/promises", () => ({
  mkdtemp: mocks.mkdtemp,
  readFile: mocks.readFile,
  rm: mocks.rm,
  writeFile: mocks.writeFile
}));

import { reviewTirionProposal } from "../src/services/tirion.js";

describe("Tirion review service", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.mkdtemp.mockResolvedValue("/tmp/nightwatch-test");
    mocks.writeFile.mockResolvedValue(undefined);
    mocks.rm.mockResolvedValue(undefined);

    mocks.execFileAsync.mockResolvedValue({
      stdout: "",
      stderr: ""
    });
  });

  it("rejects an empty proposal without running Tirion", async () => {
    const result = await reviewTirionProposal({ proposal: "   " });

    expect(result.verdict).toBe("REJECT");
    expect(result.error).toBe("Empty proposal cannot be reviewed.");
    expect(mocks.execFileAsync).not.toHaveBeenCalled();
    expect(mocks.mkdtemp).not.toHaveBeenCalled();
  });

  it("rejects a proposal contradicted by source context", async () => {
    const result = await reviewTirionProposal({
      proposal: "Replace process.loadEnvFile because it is not a Node.js API.",
      sourceContext: "Verified environment: Node.js v26.14.0, process.loadEnvFile is a function."
    });

    expect(result.verdict).toBe("REJECT");
    expect(result.safety_concerns.length).toBeGreaterThan(0);
    expect(mocks.execFileAsync).not.toHaveBeenCalled();
  });

  it("accepts a valid completed Tirion review", async () => {
    mocks.readFile
      .mockResolvedValueOnce(JSON.stringify({
        outcome: { status: "completed" },
        exit_code: 0
      }))
      .mockResolvedValueOnce(JSON.stringify({
        verdict: "APPROVE",
        findings: [],
        false_positives: [],
        safety_concerns: [],
        recommendation: "Proposal passes independent review."
      }));

    const result = await reviewTirionProposal({
      proposal: "Add input validation to the request handler."
    });

    expect(result.verdict).toBe("APPROVE");
    expect(result.humanApprovalRequired).toBe(true);
    expect(mocks.execFileAsync).toHaveBeenCalledOnce();
    expect(mocks.rm).toHaveBeenCalledWith(
      "/tmp/nightwatch-test",
      { recursive: true, force: true }
    );
  });

  it("rejects when Tirion does not complete", async () => {
    mocks.readFile.mockResolvedValueOnce(JSON.stringify({
      outcome: { status: "failed" },
      exit_code: 1
    }));

    const result = await reviewTirionProposal({
      proposal: "Add input validation."
    });

    expect(result.verdict).toBe("REJECT");
    expect(result.error).toBe("Tirion did not complete successfully.");
    expect(mocks.rm).toHaveBeenCalledOnce();
  });

  it("rejects invalid review JSON", async () => {
    mocks.readFile
      .mockResolvedValueOnce(JSON.stringify({
        outcome: { status: "completed" },
        exit_code: 0
      }))
      .mockResolvedValueOnce('{invalid json');

    const result = await reviewTirionProposal({
      proposal: "Add input validation."
    });

    expect(result.verdict).toBe("REJECT");
    expect(result.error).toContain("Tirion review failed:");
    expect(mocks.rm).toHaveBeenCalledOnce();
  });

  it("rejects an invalid review structure", async () => {
    mocks.readFile
      .mockResolvedValueOnce(JSON.stringify({
        outcome: { status: "completed" },
        exit_code: 0
      }))
      .mockResolvedValueOnce(JSON.stringify({
        verdict: "APPROVE",
        findings: [],
        false_positives: [],
        safety_concerns: [],
        recommendation: "   "
      }));

    const result = await reviewTirionProposal({
      proposal: "Add input validation."
    });

    expect(result.verdict).toBe("REJECT");
    expect(result.error).toBe("Tirion returned an invalid review structure.");
  });

  it("fails closed when the CLI throws an error", async () => {
    mocks.execFileAsync.mockRejectedValueOnce(
      new Error("Tirion CLI unavailable")
    );

    const result = await reviewTirionProposal({
      proposal: "Add input validation."
    });

    expect(result.verdict).toBe("REJECT");
    expect(result.error).toContain("Tirion CLI unavailable");
    expect(mocks.rm).toHaveBeenCalledOnce();
  });
});

describe("Tirion non-Error failures", () => {
  it("handles CLI rejection with a non-Error value", async () => {
    mocks.execFileAsync.mockRejectedValueOnce("Unexpected CLI failure");

    const result = await reviewTirionProposal({
      proposal: "Add input validation."
    });

    expect(result.verdict).toBe("REJECT");
    expect(result.error).toContain("Unexpected CLI failure");
    expect(mocks.rm).toHaveBeenCalledOnce();
  });
});
