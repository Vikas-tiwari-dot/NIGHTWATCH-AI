import { existsSync } from "node:fs";
import { formatPreflight, runPreflight } from "./preflight.js";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const online = process.argv.includes("--online");

console.log(
  online
    ? "Preflight (ONLINE: contacts Groq, SonarCloud and local Ollama)\n"
    : "Preflight (offline: no network calls)\n"
);

runPreflight({ online })
  .then((result) => {
    console.log(formatPreflight(result));
    console.log(result.ok ? "\nPreflight passed." : "\nPreflight FAILED.");
    process.exitCode = result.ok ? 0 : 1;
  })
  .catch((error) => {
    console.error("Preflight error:", error);
    process.exitCode = 1;
  });
