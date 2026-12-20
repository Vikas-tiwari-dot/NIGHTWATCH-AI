import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { formatPreflight, runPreflight } from "../src/preflight.js";

let root: string;
let bin: string;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "nightwatch-preflight-"));
  bin = path.join(root, "bin");

  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(bin);
  await writeFile(path.join(root, "package.json"), '{"name":"nightwatch-ai"}');
  await writeFile(path.join(root, "src", "index.ts"), "");
  await writeFile(path.join(bin, "tirion"), "#!/bin/sh\n");
  await chmod(path.join(bin, "tirion"), 0o755);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const goodEnv = () => ({
  GROQ_API_KEY: "gsk_real_looking_key_123",
  SONAR_TOKEN: "sqa_real_looking_token_456",
  PATH: bin
});

const find = (result: Awaited<ReturnType<typeof runPreflight>>, name: string) =>
  result.checks.find((check) => check.name === name)!;

describe("offline preflight", () => {
  it("passes with a complete configuration and makes no network call", async () => {
    const fetchFn = vi.fn();
    const result = await runPreflight({ env: goodEnv(), cwd: root, fetchFn: fetchFn as any });

    expect(result.ok).toBe(true);
    expect(result.checks.map((c) => c.name)).toEqual([
      "GROQ_API_KEY", "SONAR_TOKEN", "tirion", "repo-root", "runs-dir"
    ]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing GROQ key", { GROQ_API_KEY: "" }, "GROQ_API_KEY"],
    ["a placeholder GROQ key", { GROQ_API_KEY: "your_groq_api_key" }, "GROQ_API_KEY"],
    ["a missing Sonar token", { SONAR_TOKEN: undefined }, "SONAR_TOKEN"],
    ["a token containing whitespace", { SONAR_TOKEN: "a b" }, "SONAR_TOKEN"],
    ["tirion missing from PATH", { PATH: "/nonexistent" }, "tirion"]
  ])("fails on %s", async (_name, override, check) => {
    const result = await runPreflight({ env: { ...goodEnv(), ...override }, cwd: root });

    expect(result.ok).toBe(false);
    expect(find(result, check).status).toBe("fail");
  });

  it("fails outside the repository root", async () => {
    const elsewhere = await mkdtemp(path.join(tmpdir(), "nightwatch-elsewhere-"));

    try {
      const result = await runPreflight({ env: goodEnv(), cwd: elsewhere });

      expect(find(result, "repo-root").status).toBe("fail");
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it("never prints secret values", async () => {
    const result = await runPreflight({ env: goodEnv(), cwd: root });
    const output = formatPreflight(result);

    expect(output).not.toContain("gsk_real_looking_key_123");
    expect(output).not.toContain("sqa_real_looking_token_456");
    expect(output).toContain("PASS  GROQ_API_KEY");
  });
});

describe("online preflight (mocked network)", () => {
  const route = (overrides: Record<string, () => Response> = {}) =>
    vi.fn(async (url: any) => {
      const target = String(url);
      for (const [needle, make] of Object.entries(overrides)) {
        if (target.includes(needle)) return make();
      }
      if (target.includes("groq.com")) return json({ data: [{ id: "openai/gpt-oss-120b" }] });
      if (target.includes("authentication/validate")) return json({ valid: true });
      if (target.includes("components/show")) return json({ component: {} });
      return json({ models: [{ name: "qwen2.5-coder:3b" }] });
    });

  const run = (fetchFn: any, env: NodeJS.ProcessEnv = goodEnv()) =>
    runPreflight({ env, cwd: root, online: true, fetchFn });

  it("passes when every service responds correctly, with the key sent only as a header", async () => {
    const fetchFn = route();
    const result = await run(fetchFn);

    expect(result.ok).toBe(true);
    expect(find(result, "groq-online").status).toBe("pass");
    expect(find(result, "sonarcloud-online").status).toBe("pass");
    expect(find(result, "ollama-online").status).toBe("pass");
    expect(fetchFn.mock.calls.every(([url]) => !String(url).includes("gsk_real"))).toBe(true);
  });

  it.each([
    ["Groq rejecting the key", { "groq.com": () => json({}, 401) }, "groq-online"],
    ["a Groq account without the model", { "groq.com": () => json({ data: [{ id: "other" }] }) }, "groq-online"],
    ["SonarCloud rejecting the token", { "authentication/validate": () => json({ valid: false }) }, "sonarcloud-online"],
    ["an unreadable Sonar project", { "components/show": () => json({}, 404) }, "sonarcloud-online"],
    ["Ollama without the model", { "/api/tags": () => json({ models: [{ name: "llama3" }] }) }, "ollama-online"],
    ["Ollama returning an error", { "/api/tags": () => json({}, 500) }, "ollama-online"]
  ])("fails on %s", async (_name, overrides, check) => {
    const result = await run(route(overrides));

    expect(result.ok).toBe(false);
    expect(find(result, check).status).toBe("fail");
  });

  it("reports a network error as a failed check instead of throwing", async () => {
    const fetchFn = vi.fn(async () => { throw new Error("ECONNREFUSED"); });
    const result = await run(fetchFn);

    expect(result.ok).toBe(false);
    expect(find(result, "ollama-online").detail).toContain("ECONNREFUSED");
  });

  it("honours OLLAMA_HOST", async () => {
    const fetchFn = route();

    await run(fetchFn, { ...goodEnv(), OLLAMA_HOST: "10.0.0.5:11434" });

    expect(fetchFn.mock.calls.some(([url]) => String(url) === "http://10.0.0.5:11434/api/tags")).toBe(true);
  });
});
