# NIGHTWATCH AI 🌙

An autonomous, crash-resilient AI engineering workflow that analyzes software code, identifies potential problems, and proposes safe fixes while keeping developers in control.

## Project Goal

NIGHTWATCH AI aims to act as an AI engineering team that can inspect a codebase, analyze quality issues, propose fixes, validate changes, and recover interrupted workflows from saved checkpoints.

## Current Architecture

- **Omega Scanner Agent:** analyzes source code for bugs, security risks, maintainability and reliability issues.
- **Omega Fixer Agent:** proposes minimal fixes and unified diffs.
- **Checkpoint Store:** persists workflow state for recovery.
- **Recovery Workflow:** resumes from the last saved checkpoint without rerunning completed workflow steps.
- **SonarCloud ingestion:** retrieves every unresolved issue (paginated, 10-page hard limit; fails instead of analyzing partial results).
- **Targeted source context:** only the lines SonarCloud reported, with surrounding context, within fixed UTF-8 byte budgets (8 KiB source, 12 KiB total input). Oversized input is rejected, never truncated.
- **Tirion review:** an independent local review of each proposal (fail-closed).
- **Human approval:** exact `APPROVE <proposalHash>` confirmation in an interactive terminal. No patch is ever applied automatically.
- **Monitoring:** run log events under `runs/` and a read-only dashboard (`npm run dashboard:api`).
- **Continuous runner:** opt-in, locked, deadline-bounded repeated analysis (see below).

## Technology Stack

- TypeScript
- Node.js
- Future AGI Omega
- Groq model provider
- Vitest
- GitHub

## Current Features

- Sequential multi-agent workflow.
- Scanner and Fixer agents.
- Persistent checkpoint storage.
- Crash and restart recovery.
- Timestamped execution evidence.
- Automated tests.

## Recovery Demonstration

Run a workflow and intentionally stop it after the Scanner step:

```bash
npm run dev -- --crash-after-scanner
```

Resume from the saved checkpoint:

```bash
npm run dev -- --resume
```

## Setup

Requirements:

- Node.js 22.18 or newer, and `npm install`.
- `GROQ_API_KEY` and `SONAR_TOKEN` (in `.env` or the environment). A missing key fails the cycle immediately.
- The `tirion` CLI on `PATH`, with a local Ollama profile named `ollama-2` serving `qwen2.5-coder:3b`. Without it Tirion fails closed (every proposal is rejected).
- The local checkout must match the commit SonarCloud analyzed. A missing file or an issue line past the end of a file stops the run with an error.

```env
GROQ_API_KEY=your_groq_api_key
SONAR_TOKEN=your_sonarcloud_token
```

Run once (interactive, asks for human approval when Tirion approves a diff):

```bash
npm run dev
```

Test and build:

```bash
npm test
npm run build
```

## SonarQube Cloud

Project: NIGHTWATCH-AI

Dashboard: https://sonarcloud.io/summary/overall?id=Vikas-tiwari-dot_NIGHTWATCH-AI&branch=main

SonarQube Cloud analysis is configured for the main branch. Quality Gate verification is in progress.

## Not Yet Implemented

- Automatic or assisted patch application (deliberately absent).
- An end-to-end validation pipeline that checks proposed diffs against the real files.
- Batching when there are more unresolved issues than fit the input budget (the run fails with a clear error instead).

## Safety Principles

- AI agents propose changes; they do not claim changes have been applied.
- Tests and quality checks must verify proposed changes.
- Human approval is required before merging.
- Checkpoints preserve progress across interrupted executions.

## Hackathon

Built by Team Twin Sparks for the Night Shift hackathon.

Repository: https://github.com/Vikas-tiwari-dot/NIGHTWATCH-AI

## Continuous Runner

Starting the runner executes the real NIGHTWATCH workflow against Groq, SonarCloud and Tirion. It is opt-in: it refuses to start unless `NIGHTWATCH_CONFIRM_CONTINUOUS=YES` is set exactly.

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `NIGHTWATCH_CONFIRM_CONTINUOUS` | none (required) | Must be exactly `YES`. |
| `NIGHTWATCH_DURATION_MS` | `21600000` (6 h) | Total run deadline. |
| `NIGHTWATCH_MAX_CYCLES` | `12` | Maximum workflow cycles. |
| `NIGHTWATCH_CYCLE_DELAY_MS` | `5000` | Pause between cycles. |
| `NIGHTWATCH_CYCLE_TIMEOUT_MS` | `1200000` (20 min) | Per-cycle timeout. |

Invalid values are rejected before the lock is taken. The run ends at whichever comes first: the deadline, the cycle limit, a failed cycle, or a shutdown request. With the default 5-second delay, 12 cycles normally finish well before six hours; raise `NIGHTWATCH_CYCLE_DELAY_MS` to spread them out. Each cycle repeats the same analysis because no patch is applied between cycles.

### Cycles

Each cycle runs `src/index.ts` as a child process in its own process group, with stdin ignored and `NIGHTWATCH_NON_INTERACTIVE=1`, so it can never prompt for or receive approval. Its checkpoint is `runs/continuous/<session>/cycle-NNN.json`.

- Exit 0: completed. Exit 3: completed, a proposal is **blocked pending human review** (counted in `blockedCycles`, not a failure; the run continues). Review it in the evidence file (`runs/<timestamp>.json`) and run `npm run dev` yourself to approve interactively.
- Any other non-zero exit, or a cycle timeout, is a failed cycle and **stops the session**.
- A restarted runner begins a new session; it does not resume an interrupted cycle. Resume that cycle manually with `NIGHTWATCH_CHECKPOINT_PATH=<that cycle's checkpoint file> npm run dev -- --resume`.

### Deadline and timeouts

Each cycle's timeout is `min(cycle timeout, time remaining)`. When it expires the runner sends SIGTERM to the child's process group, SIGKILL after 5 s, and waits 5 s more for confirmation. A cycle stopped at the total deadline is recorded as `deadlineInterruptedCycles`, not as a failure.

**Limitation:** because the kill sequence starts at the deadline, the process can legitimately run up to about 10 seconds past it (5 s grace + 5 s confirmation). The runner never starts a cycle after the deadline, and its between-cycle wait is capped so it cannot sleep past it.

### Shutdown

- First SIGINT/SIGTERM: stop starting new cycles and wait for the active cycle. That can take up to the cycle timeout (20 min by default). The child is in a separate process group, so Ctrl+C does not reach it directly.
- Second signal: SIGKILL to the child's process group.
- Waiting between cycles is checked every second, so a shutdown request ends the wait promptly, and the wait is capped at the time left before the deadline.
- If the runner crashes, is SIGKILLed or its terminal closes, each workflow child checks every ~5 seconds (`NIGHTWATCH_RUNNER_PID`) whether the runner is still alive and, if it is confirmed gone, sends SIGTERM to its own process group and exits. Until that check fires, and for any descendant that left the group or ignores SIGTERM, an orphan can survive: cleanup is best-effort, not guaranteed. Run inside `tmux` or `screen`, and after a crash check for a leftover `tsx src/index.ts` process before restarting.
- Descendants that leave the child's process group are not cleaned up.

### Lock and recovery

The runner holds `runs/continuous/.runner-lock/` while it runs and refuses to start a second runner. A stale, ownerless, or invalid lock is **never** deleted automatically. If the lock is retained after a run (unconfirmed child exit) or after a crash:

1. Read `runs/continuous/.runner-lock/owner.json` for the PID.
2. Confirm that PID and any `tsx src/index.ts` child are not running (`ps`).
3. Only then remove the directory: `rm -r runs/continuous/.runner-lock`.

### Files

- Session checkpoints and `summary.json`: `runs/continuous/<session>/`
- Per-run evidence (includes `runId`): `runs/<timestamp>.json`
- Run log and dashboard data: `runs/` (see `src/services/run-logger.ts`)
- All of `runs/` is git-ignored.

### Safety guarantees

Automatic patch application does not exist in this codebase (`patchApplied` is always false). Human approval requires the exact `APPROVE <proposalHash>` in an interactive terminal; in a non-interactive run approval is always BLOCKED.

### Preflight and pre-run checklist

`npm run preflight` is offline: it checks `GROQ_API_KEY` and `SONAR_TOKEN` (set, not placeholders), that the `tirion` CLI is on `PATH` (found, never executed), that you are in the repository root, and that `runs/continuous` is writable. The continuous runner runs this same offline check automatically before it takes the lock and refuses to start if it fails.

`npm run preflight -- --online` additionally contacts Groq (key accepted, model `openai/gpt-oss-120b` listed), SonarCloud (token valid, project readable) and your local Ollama (`OLLAMA_HOST`, default `127.0.0.1:11434`, model `qwen2.5-coder:3b` pulled). It is opt-in and never run automatically. It lists models and validates tokens; it does not run a workflow or generate tokens. Secrets are never printed.

**Not checked by preflight:** that Tirion's own `ollama-2` provider profile exists and works. Verify it manually once.

Checklist before authorizing the six-hour run:

1. `git status` clean on the intended commit; `npm test` and `npm run build` pass.
2. `npm run preflight -- --online` passes.
3. Your local checkout matches the commit SonarCloud analyzed.
4. Your Groq plan's limits cover the planned number of cycles.
5. You chose `NIGHTWATCH_MAX_CYCLES` and `NIGHTWATCH_CYCLE_DELAY_MS`.
6. You are inside `tmux` or `screen`, in the repository root, and have the lock-recovery steps above at hand.

### Six-hour run command (requires the owner's explicit authorization)

**Do not run this without explicit authorization.** It starts the real workflow against external services for up to six hours:

```bash
NIGHTWATCH_CONFIRM_CONTINUOUS=YES \
NIGHTWATCH_DURATION_MS=21600000 \
NIGHTWATCH_MAX_CYCLES=12 \
NIGHTWATCH_CYCLE_DELAY_MS=1500000 \
npm run omega:continuous
```

(12 cycles with a 25-minute delay is about five to six hours; adjust the delay and cycle count to taste.)

### Known limitations

- Tirion reviews untrusted text (repository source and an LLM-written proposal). Both are wrapped in markers carrying a random per-call token and the model is told to treat them as data, but a language model can still be fooled. This is defense in depth, not a guarantee: a Tirion APPROVE only gates the human prompt, never applies anything, and you see the full proposal before approving.
- After a cycle timeout the runner SIGKILLs the child's whole process group even if the child exited on SIGTERM, so surviving descendants in that group are cleaned up. Descendants that moved to another process group are still not.
- `NIGHTWATCH_DURATION_MS` and `NIGHTWATCH_CYCLE_TIMEOUT_MS` may not exceed 2147483647 (about 24.8 days), the largest delay a Node timer supports.
- Start the runner from the repository root: the lock and session paths are relative to the working directory.
- Source files are opened without following a final symlink and must match the file that was validated (same device and inode), which detects most swap attacks. A local attacker with write access who swaps an intermediate directory in the instant between validation and reading cannot be ruled out entirely.
- Recovered checkpoints are fully shape-checked (including every SonarQube issue). A malformed, partial or oversized checkpoint is refused, never repaired.
- If SonarCloud's issue count changes while pages are being fetched, the cycle fails instead of analyzing a possibly inconsistent snapshot.
- Cycles are identical while no patch is applied, so extra cycles add API usage but no new information.
- Groq's free tier limits requests per minute and per day; a scanner plus fixer call in the same minute can still return 429. There is no retry or backoff, so such a cycle fails and stops the session.
- Checkpoints from before the targeted-source change cannot be resumed (the workflow graph changed).
- Tirion, Ollama and the network are external; a hung call is bounded only by the per-cycle timeout.
