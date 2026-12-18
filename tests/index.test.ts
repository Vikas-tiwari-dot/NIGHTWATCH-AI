import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  existsSync: vi.fn(),
  runNightwatch: vi.fn(),
}));

vi.mock("node:fs", () => ({
  existsSync: mocks.existsSync,
}));

vi.mock("../src/orchestrator.js", () => ({
  runNightwatch: mocks.runNightwatch,
}));

describe("CLI entry point", () => {
  const originalApiKey = process.env.GROQ_API_KEY;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();

    process.env.GROQ_API_KEY = "test-key";
    process.exitCode = 0;

    mocks.existsSync.mockReturnValue(false);
    mocks.runNightwatch.mockResolvedValue(undefined);

    vi.spyOn(process, "loadEnvFile").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();

    if (originalApiKey === undefined) {
      delete process.env.GROQ_API_KEY;
    } else {
      process.env.GROQ_API_KEY = originalApiKey;
    }

    process.exitCode = 0;
  });

  it("loads .env when the file exists", async () => {
    mocks.existsSync.mockReturnValue(true);

    await import("../src/index.js");

    expect(process.loadEnvFile).toHaveBeenCalledWith(".env");
    expect(mocks.runNightwatch).toHaveBeenCalledOnce();
  });

  it("starts without loading .env when the file is absent", async () => {
    mocks.existsSync.mockReturnValue(false);

    await import("../src/index.js");

    expect(process.loadEnvFile).not.toHaveBeenCalled();
    expect(mocks.runNightwatch).toHaveBeenCalledOnce();
  });

  it("throws when GROQ_API_KEY is missing", async () => {
    delete process.env.GROQ_API_KEY;

    await expect(import("../src/index.js")).rejects.toThrow(
      "GROQ_API_KEY missing. Configure it in .env"
    );

    expect(mocks.runNightwatch).not.toHaveBeenCalled();
  });

  it("logs startup failures and sets exit code", async () => {
    const error = new Error("simulated startup failure");
    mocks.runNightwatch.mockRejectedValue(error);

    await import("../src/index.js");

    await vi.waitFor(() => {
      expect(console.error).toHaveBeenCalledWith(
        "\n❌ NIGHTWATCH failed:",
        error
      );
      expect(process.exitCode).toBe(1);
    });
  });
});
