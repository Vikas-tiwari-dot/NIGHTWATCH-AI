import { describe, expect, it, vi } from "vitest";
import {
  evaluateApprovalResponse,
  hashProposal,
  requestHumanApproval
} from "../src/services/approval.js";

describe("human approval service", () => {
  const proposal = "Proposed safe change.";
  const requestedAt = new Date("2026-12-19T10:00:00.000Z");
  const decidedAt = new Date("2026-12-19T10:01:00.000Z");

  it("approves only the exact proposal-bound confirmation", () => {
    const hash = hashProposal(proposal);

    const result = evaluateApprovalResponse(
      proposal,
      `APPROVE ${hash}`,
      requestedAt,
      decidedAt
    );

    expect(result.status).toBe("APPROVED");
    expect(result.proposalHash).toBe(hash);
  });

  it("rejects a generic yes response", () => {
    const result = evaluateApprovalResponse(
      proposal,
      "yes",
      requestedAt,
      decidedAt
    );

    expect(result.status).toBe("REJECTED");
  });

  it("rejects a confirmation for a different proposal", () => {
    const wrongHash = hashProposal("Different proposal");

    const result = evaluateApprovalResponse(
      proposal,
      `APPROVE ${wrongHash}`,
      requestedAt,
      decidedAt
    );

    expect(result.status).toBe("REJECTED");
  });

  it("rejects incorrect capitalization or extra text", () => {
    const hash = hashProposal(proposal);

    const result = evaluateApprovalResponse(
      proposal,
      `approve ${hash} please`,
      requestedAt,
      decidedAt
    );

    expect(result.status).toBe("REJECTED");
  });

  it("blocks an empty proposal", () => {
    const result = evaluateApprovalResponse(
      "",
      "APPROVE anything",
      requestedAt,
      decidedAt
    );

    expect(result.status).toBe("BLOCKED");
  });

  it("records the full SHA-256 hash and timestamps", () => {
    const result = evaluateApprovalResponse(
      proposal,
      "no",
      requestedAt,
      decidedAt
    );

    expect(result.proposalHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.requestedAt).toBe(requestedAt.toISOString());
    expect(result.decidedAt).toBe(decidedAt.toISOString());
  });
});


describe("interactive human approval", () => {
  const proposal = "Proposed safe change.";

  it("blocks an empty proposal before opening a terminal", async () => {
    const createTerminal = vi.fn();

    const result = await requestHumanApproval("   ", {
      inputIsTTY: true,
      outputIsTTY: true,
      createTerminal
    });

    expect(result.status).toBe("BLOCKED");
    expect(result.reason).toBe("Empty proposal cannot be approved.");
    expect(createTerminal).not.toHaveBeenCalled();
  });

  it("blocks when either stream is not a TTY", async () => {
    const createTerminal = vi.fn();

    const result = await requestHumanApproval(proposal, {
      inputIsTTY: true,
      outputIsTTY: false,
      createTerminal
    });

    expect(result.status).toBe("BLOCKED");
    expect(result.reason).toContain("interactive terminal");
    expect(createTerminal).not.toHaveBeenCalled();
  });

  it("approves only the exact proposal hash and closes the terminal", async () => {
    const hash = hashProposal(proposal);
    const terminal = {
      question: vi.fn().mockResolvedValue(`APPROVE ${hash}`),
      close: vi.fn()
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const result = await requestHumanApproval(proposal, {
        inputIsTTY: true,
        outputIsTTY: true,
        createTerminal: () => terminal
      });

      expect(result.status).toBe("APPROVED");
      expect(result.proposalHash).toBe(hash);
      expect(terminal.question).toHaveBeenCalledOnce();
      expect(terminal.close).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith("Proposal SHA-256:", hash);
    } finally {
      log.mockRestore();
    }
  });

  it("rejects a non-matching response and closes the terminal", async () => {
    const terminal = {
      question: vi.fn().mockResolvedValue("APPROVE wrong-hash"),
      close: vi.fn()
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const result = await requestHumanApproval(proposal, {
        inputIsTTY: true,
        outputIsTTY: true,
        createTerminal: () => terminal
      });

      expect(result.status).toBe("REJECTED");
      expect(terminal.close).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it("closes the terminal when reading the response throws", async () => {
    const terminal = {
      question: vi.fn().mockRejectedValue(new Error("input failed")),
      close: vi.fn()
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      await expect(requestHumanApproval(proposal, {
        inputIsTTY: true,
        outputIsTTY: true,
        createTerminal: () => terminal
      })).rejects.toThrow("input failed");

      expect(terminal.close).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });
});

describe("non-interactive approval", () => {
  it("never prompts or approves, even with a TTY and a correct terminal answer", async () => {
    vi.stubEnv("NIGHTWATCH_NON_INTERACTIVE", "1");

    try {
      const proposal = "Proposed safe change.";
      const question = vi.fn().mockResolvedValue(`APPROVE ${hashProposal(proposal)}`);
      const createTerminal = vi.fn(() => ({ question, close: vi.fn() }));

      const result = await requestHumanApproval(proposal, {
        inputIsTTY: true,
        outputIsTTY: true,
        createTerminal: createTerminal as any
      });

      expect(result.status).toBe("BLOCKED");
      expect(result.reason).toContain("Non-interactive run");
      expect(result.proposalHash).toBe(hashProposal(proposal));
      expect(createTerminal).not.toHaveBeenCalled();
      expect(question).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("approval prompt content", () => {
  it("shows the full proposal before asking for confirmation", async () => {
    const proposal = "--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1 +1 @@\n-old\n+new";
    const logged: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args) => {
      logged.push(args.join(" "));
    });
    const question = vi.fn().mockResolvedValue("no");

    try {
      await requestHumanApproval(proposal, {
        inputIsTTY: true,
        outputIsTTY: true,
        createTerminal: () => ({ question, close: vi.fn() }) as any
      });
    } finally {
      spy.mockRestore();
    }

    const proposalIndex = logged.findIndex((line) => line.includes("+new"));
    const hashIndex = logged.findIndex((line) => line.includes("Proposal SHA-256"));

    expect(proposalIndex).toBeGreaterThanOrEqual(0);
    expect(proposalIndex).toBeLessThan(hashIndex);
    expect(question).toHaveBeenCalledOnce();
  });
});
