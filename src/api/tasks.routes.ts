import type { FastifyInstance, FastifyReply } from "fastify";

import { redactLogText } from "../security/log-redactor.js";
import type { TaskManager } from "../tasks/task-manager.js";
import type { StoredTask } from "../tasks/types.js";

function publicTask(task: StoredTask) {
  return {
    taskId: task.taskId,
    agent: task.agent,
    role: task.role,
    status: task.status,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
    ...(task.finishedAt === undefined ? {} : { finishedAt: task.finishedAt }),
    ...(task.exitCode === undefined ? {} : { exitCode: task.exitCode }),
    ...(task.summary === undefined ? {} : { summary: task.summary }),
    ...(task.errorCode === undefined ? {} : { errorCode: task.errorCode }),
    validationSummary: task.validationSummary ?? { passed: 0, failed: 0, notRun: 0 },
    reviewVerdict: task.reviewVerdict ?? null,
    ...(task.reportPath === undefined ? {} : { reportFile: task.reportPath }),
    ...(task.worktreePath === undefined ? {} : { worktreePath: task.worktreePath }),
    ...(task.worktreeBranch === undefined ? {} : { worktreeBranch: task.worktreeBranch }),
    ...(task.worktreeCleaned === undefined ? {} : { worktreeCleaned: task.worktreeCleaned }),
  };
}

function invalidRequest(reply: FastifyReply, error: unknown) {
  const rawMessage = error instanceof Error ? error.message : "Invalid task request";
  return reply.code(400).send({
    error: "invalid_request",
    message: redactLogText(rawMessage).slice(0, 500),
  });
}

export async function registerTaskRoutes(
  app: FastifyInstance,
  manager: TaskManager,
): Promise<void> {
  app.post("/v1/tasks", async (request, reply) => {
    try {
      const task = await manager.create(request.body);
      return reply.code(202).send(publicTask(task));
    } catch (error) {
      return invalidRequest(reply, error);
    }
  });

  app.get<{ Params: { taskId: string } }>("/v1/tasks/:taskId", async (request, reply) => {
    const task = await manager.get(request.params.taskId);
    if (task === undefined) return reply.code(404).send({ error: "not_found" });
    return publicTask(task);
  });

  app.post<{ Params: { taskId: string } }>(
    "/v1/tasks/:taskId/cancel",
    async (request, reply) => {
      const task = await manager.cancel(request.params.taskId);
      if (task === undefined) return reply.code(404).send({ error: "not_found" });
      return reply.code(202).send(publicTask(task));
    },
  );
}
