# n8n Integration

These workflows target the local bridge at `http://127.0.0.1:8787`.

## Workflows

- `local-agent-codex-claude.json`: health check, Codex task creation, status polling, Claude review creation, review polling, combined result.
- `local-agent-cancel.json`: cancel a queued or running task by task ID.

Open n8n, edit the `Task Parameters` or `Cancel Parameters` node when needed, and click **Execute workflow**.

Published local Webhooks:

- `POST http://127.0.0.1:5678/webhook/local-agent-run`
- `POST http://127.0.0.1:5678/webhook/local-agent-cancel` with `{ "taskId": "..." }`

The default development workflow operates on this repository through an isolated Git Worktree. It does not merge or push changes.
