# Local Agent Orchestrator V1.1

[工作树基线与分支切换实验](docs/engineering.md) · [CI](https://github.com/dassin-alan/local-agent-orchestrator/actions/workflows/ci.yml)

Windows 本地 Agent Bridge：Codex 在隔离 Git Worktree 中开发，Bridge 独立验收，Claude Code 只读审查。服务只监听 `127.0.0.1:8787`。

V1.1 仍然只有两个真实 Agent：

- Codex：developer，允许在任务 Worktree 中写入。
- Claude Code：reviewer，只开放 `Read,Glob,Grep`，必须绑定成功的 Codex 任务。

Hermes、OpenCode、Grok、Antigravity 未接入。本版没有数据库、面板、自动合并、Push 或部署。

## 成功语义

Agent 进程退出码为 0 只会进入 `agent_completed`，不会直接成为 `succeeded`。

Developer 必须依次通过：输出解析、Worktree 归属、Git 状态和 Diff、禁止文件检查、Git 配置完整性检查、服务器配置的全部验证命令、结构化报告原子写入。任一验证命令失败为 `verification_failed`。

Reviewer 必须输出严格 JSON，`verdict` 只能是 `PASS`、`FAIL`、`INCONCLUSIVE`：

- `PASS` 且 `blockingIssues=[]`：`succeeded`
- `FAIL` 且至少一个阻塞问题：`review_failed`
- `INCONCLUSIVE` 且说明限制：`inconclusive`
- JSON 无效：`failed/reviewer_output_invalid`

完整状态：

```text
queued, waiting_for_lock, running, agent_completed, verifying,
verification_failed, review_pending, review_failed, inconclusive,
succeeded, failed, cancelled, timeout, requires_approval
```

## 安装与运行

在仓库根目录执行。项目授权列表默认为空。实际调用前，请在本地配置可信仓库、验证命令和提示文件，替换下文及 n8n 示例中的路径占位符。真实任务可能产生模型费用。

要求：Windows 10/11、Node.js 24+、Git CLI、已登录的 Codex CLI 与 Claude Code CLI。

```powershell
npm.cmd ci
New-Item -ItemType Directory -Force workspaces
Copy-Item config/bridge.example.json config/bridge.config.json
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
npm.cmd start
```

健康检查不会调用付费模型：

```powershell
Invoke-RestMethod http://127.0.0.1:8787/health
```

它会检查数据目录读写、Git、Codex、Claude 和调度器状态；组件不可用时返回 `degraded`。

## API

接口保持四个：

```text
GET  /health
POST /v1/tasks
GET  /v1/tasks/:taskId
POST /v1/tasks/:taskId/cancel
```

Developer 请求：

```json
{
  "agent": "codex",
  "role": "developer",
  "workspace": "<absolute-repository-path>",
  "promptFile": "<absolute-repository-path>\\n8n\\prompts\\codex-demo.md",
  "timeoutSeconds": 600,
  "idempotencyKey": "n8n-123-developer"
}
```

Reviewer 请求必须提供同仓库成功开发任务的 `sourceTaskId`：

```json
{
  "agent": "claude",
  "role": "reviewer",
  "workspace": "<absolute-repository-path>",
  "promptFile": "<absolute-repository-path>\\n8n\\prompts\\claude-review-demo.md",
  "sourceTaskId": "<developer taskId>",
  "idempotencyKey": "n8n-123-reviewer"
}
```

相同 `idempotencyKey` 会返回已有任务，不会重复启动 CLI。HTTP 请求不能提交 `command`、`args`、`env`、`validationCommands` 或权限覆盖字段。

任务 API 只返回短 JSON，包括状态、摘要、`validationSummary`、`reviewVerdict` 和 `reportFile`；完整日志不通过 API 返回。

## 服务器验证配置

`config/bridge.config.json` 中的 `repositoryProfiles` 是唯一验证命令来源。模板只允许：

```text
${SOURCE_REPO}
${WORKTREE}
${TASK_ID}
```

所有命令使用 `spawn(command, args, { shell: false })`。本项目直接复用原仓库已安装的 Vitest/TypeScript 工具链，在 Worktree 上运行测试、类型检查和构建，不会在 Worktree 中执行 `npm install`，也不会联网下载依赖。

## 文件与报告

```text
data/tasks/<taskId>.json
data/logs/<taskId>.stdout.log
data/logs/<taskId>.stderr.log
data/logs/<taskId>.validation.<id>.*.log
data/reports/<taskId>.json
```

报告包含 Agent 执行、仓库和 Worktree、带状态的 changedFiles、diffStat、禁止文件、每条验证命令、Reviewer verdict、可解析的 token usage 以及错误信息。

## 安全边界

- workspace、promptFile、repositoryRoot 和 Worktree 均在 `realpath` 后重新校验；workspaceRoot 本身不可作为项目。
- Agent 环境采用白名单；未列出的 API Key、Token、Secret、云凭据、数据库凭据和代理认证不会继承。
- Git 子进程禁用交互认证、使用空 hooksPath，并支持超时与取消。
- 不调用 `git push`、`git reset --hard`、`git clean -fd`、自动 merge/rebase，也不强制清理脏 Worktree。
- `.env*`、私钥、证书、credential/secret 文件和服务账号文件变更会进入 `requires_approval`，现场保留。
- 取消/超时记录 PID 和 kill 结果；无法确认进程树已终止时不会标成普通 cancelled/timeout。
- Bridge 重启会尝试终止持久化 PID，把中断任务标为 `failed/bridge_restarted`，并保留 Worktree 和日志。

残余风险：V1.1 只支持用户自己信任的本地仓库。它不是用于执行未知来源恶意仓库的强隔离沙箱；Prompt 扫描也不是完整命令防火墙。

## n8n

现有工作流只负责触发、轮询和门禁。只有 Developer `status=succeeded`，以及 Reviewer 同时满足 `status=succeeded` 和 `reviewVerdict=PASS`，才进入 Final Report 成功分支。重试通过幂等键避免重复创建高成本任务。

## 验证

```powershell
npm.cmd test
npm.cmd run typecheck
npm.cmd run build
```

默认测试只使用临时 Git 仓库与 fake-agent，不产生模型费用。真实 Codex/Claude E2E 需要另行明确授权。
