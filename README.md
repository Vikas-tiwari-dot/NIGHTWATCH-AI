# NIGHTWATCH AI 🌙

An autonomous, crash-resilient AI engineering workflow that analyzes software code, identifies potential problems, and proposes safe fixes while keeping developers in control.

## Project Goal

NIGHTWATCH AI aims to act as an AI engineering team that can inspect a codebase, analyze quality issues, propose fixes, validate changes, and recover interrupted workflows from saved checkpoints.

## Current Architecture

- **Omega Scanner Agent:** analyzes source code for bugs, security risks, maintainability and reliability issues.
- **Omega Fixer Agent:** proposes minimal fixes and unified diffs.
- **Checkpoint Store:** persists workflow state for recovery.
- **Recovery Workflow:** resumes from the last saved checkpoint without rerunning completed workflow steps.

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

Requirements: Node.js 22.18 or newer.

```bash
npm install
```

Create `.env` and configure:

```env
GROQ_API_KEY=your_groq_api_key
```

Run:

```bash
npm run dev
```

Test:

```bash
npm test
```

Build:

```bash
npm run build
```

## SonarQube Cloud

Project: NIGHTWATCH-AI

Dashboard: https://sonarcloud.io/summary/overall?id=Vikas-tiwari-dot_NIGHTWATCH-AI&branch=main

SonarQube Cloud analysis is configured for the main branch. Quality Gate verification is in progress.

## Planned Integrations

- Tirion coding-agent integration.
- SonarQube issue ingestion and Quality Gate verification.
- End-to-end automated validation pipeline.
- Human approval before accepting or merging proposed changes.
- Extended continuous Omega execution and reliability evidence.

## Safety Principles

- AI agents propose changes; they do not claim changes have been applied.
- Tests and quality checks must verify proposed changes.
- Human approval is required before merging.
- Checkpoints preserve progress across interrupted executions.

## Hackathon

Built by Team Twin Sparks for the Night Shift hackathon.

Repository: https://github.com/Vikas-tiwari-dot/NIGHTWATCH-AI

## Continuous Runner Safety

The continuous runner is opt-in and refuses to start unless
`NIGHTWATCH_CONFIRM_CONTINUOUS=YES` is explicitly set.

The runner defaults to a six-hour duration, a maximum of 12 cycles,
a five-second delay between cycles, and a 20-minute timeout per cycle.

Do not start it unless you intend to run the actual NIGHTWATCH workflow.

First SIGINT (Ctrl+C) requests graceful shutdown. A second shutdown
signal attempts to force-terminate the active child process group.

If a cycle times out, the runner sends SIGTERM and then SIGKILL after
the configured grace period. If termination cannot be confirmed, the
runner retains its lock for manual inspection.

Runner session summaries and checkpoints are stored under
`runs/continuous/`.

A stale or invalid runner lock is never automatically deleted.
Inspect the recorded PID and verify that no runner or workflow child
is still active before manually removing `runs/continuous/.runner-lock`.

Automatic patch application is disabled. The runner does not apply
proposed patches.
