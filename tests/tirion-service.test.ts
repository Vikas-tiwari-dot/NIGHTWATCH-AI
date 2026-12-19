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

  it("sends source context to Tirion for independent review", async () => {
    mocks.readFile
      .mockResolvedValueOnce(JSON.stringify({
        outcome: { status: "completed" },
        exit_code: 0
      }))
      .mockResolvedValueOnce(JSON.stringify({
        verdict: "REJECT",
        findings: ["The proposal makes an unsupported API claim."],
        false_positives: [],
        safety_concerns: ["Verify the API claim against authoritative evidence."],
        recommendation: "Reject pending verification."
      }));

    const result = await reviewTirionProposal({
      proposal: "process.loadEnvFile is not a supported Node.js API.",
      sourceContext: 'Node.js v26.14.0: typeof process.loadEnvFile === "function".'
    });

    expect(result.verdict).toBe("REJECT");
    expect(mocks.execFileAsync).toHaveBeenCalledOnce();

    const prompt = mocks.writeFile.mock.calls[0][1] as string;
    expect(prompt).toContain("SOURCE CONTEXT:");
    expect(prompt).toContain('typeof process.loadEnvFile === "function"');
    expect(prompt).toContain("PROPOSAL:");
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
