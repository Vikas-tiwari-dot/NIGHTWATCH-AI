async function main() {
  if (typeof process.loadEnvFile === "function") {
    process.loadEnvFile(".env");
  }

  if (!process.env.GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY missing in .env");
  }

  const { runNightwatch } = await import("../src/orchestrator.js");

  const resumeMode = process.argv.includes("--resume");

  await runNightwatch({
    resumeMode,
    crashAfterScanner: !resumeMode,
    checkpointPath: "test-runs/process-crash-recovery-zero-issues.json"
  });
}

main().catch((error) => {
  console.error("Crash/recovery test failed:", error);
  process.exitCode = 1;
});
