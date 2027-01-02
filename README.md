# Local Agent Orchestrator

[Which commit did the agent actually start from?](docs/engineering.md) · [CI](https://github.com/dassin-alan/local-agent-orchestrator/actions/workflows/ci.yml)

[简体中文及 API 示例](README.zh-CN.md)

Run a development task in a separate Git worktree, validate changes with server-defined checks, and request a read-only review. The Windows bridge listens on 127.0.0.1 port 8787. It never merges or pushes changes.

## Try the offline tests

Install Git and Node.js 24 or later. Run these commands in PowerShell at the repository root. Tests use temporary repositories and simulated agents.

~~~powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
~~~

## Start a local bridge

~~~powershell
New-Item -ItemType Directory -Force workspaces
Copy-Item config/bridge.example.json config/bridge.config.json
npm.cmd start
~~~

In another terminal run Invoke-RestMethod http://127.0.0.1:8787/health. Missing command-line tools can result in degraded health. The template has no approved repository profiles.

Only use trusted local repositories. Before submitting a real task, install and sign in to the Codex and Claude Code CLIs, set the allowed workspace parent and register the repository with server-side validation commands. Replace the example paths in any imported n8n workflows. Real tasks can incur charges and write to a dedicated worktree. Keep local configuration, private prompts and task reports out of Git.

## Task lifecycle

A developer task acquires a write lock and runs in an isolated worktree. The bridge checks the diff, runs the configured commands and records a report. Review requires a successful developer task ID. A blocking finding fails the review. An inconclusive verdict requires human approval.

## Local scheduling bridge

Run one fixed mean, sum or validation program in a disposable working directory. Inputs are bounded numeric arrays. The local account still supplies process permissions. Requires Python 3 and Node 20+.

~~~sh
node bridge/jobs.cjs python "[1,3]" 10
~~~

[AgentDeck integration](https://github.com/dassin-alan/agentdeck)
