import { existsSync } from "node:fs";
import { runNightwatch } from "./orchestrator.js";
import { startParentWatchdog } from "./parent-watchdog.js";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

startParentWatchdog();

if (!process.env.GROQ_API_KEY) {
  throw new Error("GROQ_API_KEY missing. Configure it in .env");
}

runNightwatch().catch((error) => {
  console.error("\n❌ NIGHTWATCH failed:", error);
  process.exitCode = 1;
});
