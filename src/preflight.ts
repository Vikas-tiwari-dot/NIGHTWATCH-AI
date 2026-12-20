import { access, mkdir, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { SONAR_PROJECT_KEY } from "./services/sonarqube.js";

export const GROQ_MODEL = "openai/gpt-oss-120b";
export const OLLAMA_MODEL = "qwen2.5-coder:3b";

export interface PreflightCheck {
  name: string;
  status: "pass" | "fail";
  detail: string;
}

export interface PreflightResult {
  ok: boolean;
  checks: PreflightCheck[];
}

export interface PreflightOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** When true, performs network calls to Groq, SonarCloud and local Ollama. */
  online?: boolean;
  fetchFn?: typeof fetch;
}

const pass = (name: string, detail: string): PreflightCheck => ({
  name,
  status: "pass",
  detail
});
const fail = (name: string, detail: string): PreflightCheck => ({
  name,
  status: "fail",
  detail
});

function checkSecret(env: NodeJS.ProcessEnv, name: string): PreflightCheck {
  const value = env[name]?.trim();

  if (!value) return fail(name, `${name} is not set.`);
  if (/\s/.test(value) || /^your[_-]/i.test(value)) {
    return fail(name, `${name} looks like a placeholder, not a real value.`);
  }

  return pass(name, `${name} is set.`);
}

async function checkTirionOnPath(env: NodeJS.ProcessEnv): Promise<PreflightCheck> {
  for (const directory of (env.PATH ?? "").split(path.delimiter)) {
    if (!directory) continue;

    try {
      await access(path.join(directory, "tirion"), constants.X_OK);
      return pass("tirion", "tirion CLI found on PATH (not executed).");
    } catch {
      // keep looking
    }
  }

  return fail("tirion", "tirion CLI not found on PATH.");
}

async function checkRepoRoot(cwd: string): Promise<PreflightCheck> {
  try {
    const manifest = JSON.parse(await readFile(path.join(cwd, "package.json"), "utf8"));

    await access(path.join(cwd, "src", "index.ts"), constants.R_OK);

    if (manifest.name !== "nightwatch-ai") throw new Error("wrong package");

    return pass("repo-root", "Running from the NIGHTWATCH repository root.");
  } catch {
    return fail(
      "repo-root",
      "Not the NIGHTWATCH repository root (package.json / src/index.ts). Start from the repo root: the lock path is relative."
    );
  }
}

async function checkRunsWritable(cwd: string): Promise<PreflightCheck> {
  try {
    const directory = path.join(cwd, "runs", "continuous");

    await mkdir(directory, { recursive: true });
    await access(directory, constants.W_OK);

    return pass("runs-dir", "runs/continuous is writable.");
  } catch (error) {
    return fail("runs-dir", `runs/continuous is not writable: ${(error as Error).message}`);
  }
}

async function getJson(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: any }> {
  const response = await fetchFn(url, {
    headers,
    signal: AbortSignal.timeout(10_000)
  });
  let body: unknown = undefined;

  try {
    body = await response.json();
  } catch {
    // non-JSON body
  }

  return { status: response.status, body };
}

async function attempt(
  name: string,
  work: () => Promise<PreflightCheck>
): Promise<PreflightCheck> {
  try {
    return await work();
  } catch (error) {
    return fail(name, `Request failed: ${(error as Error).message}`);
  }
}

async function onlineChecks(
  env: NodeJS.ProcessEnv,
  fetchFn: typeof fetch
): Promise<PreflightCheck[]> {
  const groq = attempt("groq-online", async () => {
    const { status, body } = await getJson(
      fetchFn,
      "https://api.groq.com/openai/v1/models",
      { Authorization: `Bearer ${env.GROQ_API_KEY ?? ""}` }
    );

    if (status === 401 || status === 403) return fail("groq-online", "Groq rejected the API key.");
    if (status !== 200) return fail("groq-online", `Groq returned HTTP ${status}.`);

    const ids: unknown[] = Array.isArray(body?.data) ? body.data.map((m: any) => m?.id) : [];

    return ids.includes(GROQ_MODEL)
      ? pass("groq-online", `Groq key accepted; model ${GROQ_MODEL} is listed.`)
      : fail("groq-online", `Groq key accepted but model ${GROQ_MODEL} is not listed.`);
  });

  const sonar = attempt("sonarcloud-online", async () => {
    const auth = { Authorization: `Basic ${Buffer.from(`${env.SONAR_TOKEN ?? ""}:`).toString("base64")}` };
    const valid = await getJson(fetchFn, "https://sonarcloud.io/api/authentication/validate", auth);

    if (valid.status !== 200 || valid.body?.valid !== true) {
      return fail("sonarcloud-online", "SonarCloud rejected the token.");
    }

    const project = await getJson(
      fetchFn,
      `https://sonarcloud.io/api/components/show?component=${encodeURIComponent(SONAR_PROJECT_KEY)}`,
      auth
    );

    return project.status === 200
      ? pass("sonarcloud-online", `SonarCloud token valid; project ${SONAR_PROJECT_KEY} is readable.`)
      : fail("sonarcloud-online", `SonarCloud project ${SONAR_PROJECT_KEY} is not readable (HTTP ${project.status}).`);
  });

  const ollama = attempt("ollama-online", async () => {
    const host = (env.OLLAMA_HOST?.trim() || "127.0.0.1:11434");
    const base = /^https?:\/\//.test(host) ? host : `http://${host}`;
    const { status, body } = await getJson(fetchFn, `${base.replace(/\/$/, "")}/api/tags`);

    if (status !== 200) return fail("ollama-online", `Ollama returned HTTP ${status}.`);

    const names: unknown[] = Array.isArray(body?.models) ? body.models.map((m: any) => m?.name) : [];

    return names.includes(OLLAMA_MODEL)
      ? pass("ollama-online", `Ollama is reachable and has ${OLLAMA_MODEL}.`)
      : fail("ollama-online", `Ollama is reachable but ${OLLAMA_MODEL} is not pulled.`);
  });

  return Promise.all([groq, sonar, ollama]);
}

/**
 * Checks configuration before a run. Offline by default: environment, the
 * tirion CLI on PATH (never executed), repository root and a writable runs
 * directory. Network checks run only when online is true.
 */
export async function runPreflight(
  options: PreflightOptions = {}
): Promise<PreflightResult> {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  const checks = [
    checkSecret(env, "GROQ_API_KEY"),
    checkSecret(env, "SONAR_TOKEN"),
    await checkTirionOnPath(env),
    await checkRepoRoot(cwd),
    await checkRunsWritable(cwd)
  ];

  if (options.online) {
    checks.push(...(await onlineChecks(env, options.fetchFn ?? fetch)));
  }

  return { ok: checks.every((check) => check.status === "pass"), checks };
}

export function formatPreflight(result: PreflightResult): string {
  return result.checks
    .map((check) => `${check.status === "pass" ? "PASS" : "FAIL"}  ${check.name}: ${check.detail}`)
    .join("\n");
}
