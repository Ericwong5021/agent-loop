import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  countAgentAttempts,
  countProjectRuns,
  countTasks,
  getAgentRun,
  getProject,
  getProjectByRepoPath,
  getRun,
  getTask,
  insertAgentRun,
  insertEvent,
  insertProject,
  insertRun,
  insertTask,
  linkLegacyRunsToProject,
  listAgentRuns,
  listEvents,
  listEventsFiltered,
  listLatestAgentRuns,
  listProjects,
  listRuns,
  listRunsForProject,
  listTasks,
  updateAgentRun,
  updateRun,
  updateTask,
} from "@/lib/db";
import {
  createWorktree,
  deleteBranch,
  ensureCleanRepo,
  ensureCreatableRepoDirectory,
  ensureExistingGitRepo,
  getCurrentBranch,
  initGitRepository,
  isPathInside,
  mergeBranch,
  normalizeWindowsPath,
  removeWorktree,
} from "@/lib/git";
import {
  buildPromptForExecution,
  buildPromptForGate,
  buildPromptForSplit,
  getOpencodeArgs,
  runOpencode,
} from "@/lib/opencode";
import { spawnDetached } from "@/lib/process";
import { createId, nowIso, parseIsoTime, sleep, slugify } from "@/lib/runtime";
import { buildTaskTree } from "@/lib/tree";
import type {
  AgentRole,
  AgentRunRecord,
  EventFilter,
  ProjectRecord,
  ProjectStats,
  ProjectView,
  RunRecord,
  RunStatus,
  RunView,
  TaskRecord,
  TaskStatus,
  TreeTask,
  WorkerState,
} from "@/lib/types";

const WORKER_HEARTBEAT_MS = 5000;
const WORKER_STALE_MS = 20000;

const splitSchema = z.object({
  decision: z.enum(["split", "execute"]),
  reason: z.string().default(""),
  acceptanceCriteria: z.string().default(""),
  children: z.array(
    z.object({
      title: z.string(),
      prd: z.string(),
      acceptanceCriteria: z.string(),
    })
  ),
});

const gateSchema = z.object({
  approved: z.boolean(),
  summary: z.string().default(""),
  failedCriteria: z.array(z.string()).default([]),
  requiredFixes: z.array(z.string()).default([]),
  suggestedTests: z.array(z.string()).default([]),
});

type CreateProjectInput = {
  name: string;
  repoPath: string;
  defaultPrd?: string | null;
  defaultMaxConcurrency?: number;
  defaultMaxDepth?: number;
  defaultMaxTasks?: number;
  init?: boolean;
};

type CreateRunInput = {
  projectId?: string | null;
  repoPath?: string;
  prd?: string;
  maxConcurrency?: number;
  maxDepth?: number;
  maxTasks?: number;
};

type EventInput = {
  runId: string;
  taskId?: string | null;
  agentRunId?: string | null;
  role?: AgentRole | null;
  stream?: "stdout" | "stderr" | null;
  kind: string;
  message: string;
  payload?: unknown;
};

function resolveWorkerEntry() {
  const distWorker = path.resolve(process.cwd(), "dist", "cli", "worker.js");
  if (fs.existsSync(distWorker)) {
    return {
      command: process.execPath,
      args: [distWorker, "run-worker"],
    };
  }

  const sourceWorker = path.resolve(process.cwd(), "cli", "worker.ts");
  if (fs.existsSync(sourceWorker)) {
    return {
      command: process.execPath,
      args: ["--import", "tsx", sourceWorker, "run-worker"],
    };
  }

  throw new Error("找不到可执行的 worker 入口，请先运行 pnpm cli:build");
}

function resolveRunStatusForPause(run: RunRecord, status: RunStatus) {
  if (run.status === "done" || run.status === "blocked") {
    return run.status;
  }
  return status;
}

function unwrapJsonCandidate(text: string) {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

function tryParseCandidate<T>(candidate: string, schema: z.ZodType<T>) {
  const normalized = unwrapJsonCandidate(candidate);
  if (!normalized) return null;
  try {
    const parsed = JSON.parse(normalized) as unknown;
    const validated = schema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

export function parseJsonFromOutput<T>(text: string, schema: z.ZodType<T>) {
  const candidates = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .reverse();

  for (const line of candidates) {
    const direct = tryParseCandidate(line, schema);
    if (direct) return direct;

    try {
      const event = JSON.parse(line) as {
        part?: { text?: string };
        message?: string;
      };
      const embedded = typeof event.part?.text === "string" ? event.part.text : typeof event.message === "string" ? event.message : null;
      if (!embedded) continue;
      const parsedEmbedded = tryParseCandidate(embedded, schema);
      if (parsedEmbedded) return parsedEmbedded;
    } catch {
      continue;
    }
  }

  const fencedBlocks = Array.from(text.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi));
  for (const match of fencedBlocks.reverse()) {
    const parsed = tryParseCandidate(match[1], schema);
    if (parsed) return parsed;
  }

  const parsedWhole = tryParseCandidate(text, schema);
  if (parsedWhole) return parsedWhole;
  return null;
}

class Orchestrator {
  emit(event: EventInput) {
    insertEvent({
      runId: event.runId,
      taskId: event.taskId ?? null,
      agentRunId: event.agentRunId ?? null,
      role: event.role ?? null,
      stream: event.stream ?? null,
      kind: event.kind,
      message: event.message,
      payload: event.payload ? JSON.stringify(event.payload) : null,
      createdAt: nowIso(),
    });
  }

  async createProject(input: CreateProjectInput) {
    const repoPath = normalizeWindowsPath(input.repoPath);
    const existing = getProjectByRepoPath(repoPath);
    if (existing) {
      throw new Error(`仓库已经绑定到项目: ${existing.id}`);
    }

    if (input.init) {
      ensureCreatableRepoDirectory(repoPath);
    } else {
      ensureExistingGitRepo(repoPath);
    }

    const createdAt = nowIso();
    const project: ProjectRecord = {
      id: createId("project"),
      name: input.name,
      repoPath,
      defaultPrd: input.defaultPrd ?? null,
      defaultMaxConcurrency: input.defaultMaxConcurrency ?? 2,
      defaultMaxDepth: input.defaultMaxDepth ?? 5,
      defaultMaxTasks: input.defaultMaxTasks ?? 50,
      createdAt,
      updatedAt: createdAt,
    };

    if (input.init) {
      await initGitRepository(repoPath);
    }
    insertProject(project);
    const linkedLegacyRuns = linkLegacyRunsToProject(project.id, repoPath);
    return { project, linkedLegacyRuns };
  }

  async createRun(input: CreateRunInput) {
    const project = input.projectId ? getProject(input.projectId) : input.repoPath ? getProjectByRepoPath(normalizeWindowsPath(input.repoPath)) ?? null : null;
    const repoPath = normalizeWindowsPath(input.repoPath ?? project?.repoPath ?? "");
    if (!repoPath) {
      throw new Error("缺少 repoPath 或 projectId");
    }
    if (!fs.existsSync(repoPath)) {
      throw new Error(`目标仓库不存在: ${repoPath}`);
    }

    const prd = input.prd ?? project?.defaultPrd ?? null;
    if (!prd) {
      throw new Error("缺少 PRD，且项目没有默认 PRD");
    }

    const createdAt = nowIso();
    const runId = createId("run");
    const rootTaskId = createId("task");
    const run: RunRecord = {
      id: runId,
      projectId: project?.id ?? null,
      repoPath,
      baseBranch: "main",
      prd,
      status: "created",
      maxConcurrency: input.maxConcurrency ?? project?.defaultMaxConcurrency ?? 2,
      maxDepth: input.maxDepth ?? project?.defaultMaxDepth ?? 5,
      maxTasks: input.maxTasks ?? project?.defaultMaxTasks ?? 50,
      workerPid: null,
      startedAt: null,
      finishedAt: null,
      lastHeartbeatAt: null,
      error: null,
      createdAt,
      updatedAt: createdAt,
    };

    insertRun(run);
    insertTask({
      id: rootTaskId,
      runId,
      parentId: null,
      title: "Root PRD",
      prd,
      acceptanceCriteria: "用户给出的最终验收目标",
      status: "created",
      agentRole: "decomposer",
      depth: 0,
      retryCount: 0,
      sortOrder: 0,
      branchName: null,
      worktreePath: null,
      error: null,
      startedAt: null,
      finishedAt: null,
      createdAt,
      updatedAt: createdAt,
    });

    this.emit({
      runId,
      taskId: rootTaskId,
      kind: "run.created",
      message: "运行已创建",
      payload: {
        projectId: project?.id ?? null,
        repoPath,
        maxConcurrency: run.maxConcurrency,
        maxDepth: run.maxDepth,
        maxTasks: run.maxTasks,
      },
    });

    return run;
  }

  async startRun(input: CreateRunInput) {
    const run = await this.createRun(input);
    const { pid } = this.spawnRunWorker(run.id);
    updateRun({
      id: run.id,
      workerPid: pid ?? null,
      updatedAt: nowIso(),
    });
    return {
      runId: run.id,
      status: run.status,
      workerPid: pid ?? null,
    };
  }

  spawnRunWorker(runId: string) {
    const worker = resolveWorkerEntry();
    const result = spawnDetached(worker.command, [...worker.args, runId], process.cwd());
    return result;
  }

  async processRun(runId: string) {
    const heartbeat = setInterval(() => {
      updateRun({
        id: runId,
        lastHeartbeatAt: nowIso(),
        workerPid: process.pid,
        updatedAt: nowIso(),
      });
    }, WORKER_HEARTBEAT_MS);

    const activePromises = new Set<Promise<void>>();
    const activeTaskIds = new Set<string>();

    try {
      updateRun({
        id: runId,
        workerPid: process.pid,
        startedAt: getRun(runId)?.startedAt ?? nowIso(),
        lastHeartbeatAt: nowIso(),
        updatedAt: nowIso(),
      });

      while (true) {
        const run = getRun(runId);
        if (!run) return;

        updateRun({
          id: runId,
          lastHeartbeatAt: nowIso(),
          workerPid: process.pid,
          updatedAt: nowIso(),
        });

        if (run.status === "done" || run.status === "blocked") {
          return;
        }

        if (run.status === "paused") {
          if (activePromises.size > 0) {
            await Promise.race(activePromises);
            continue;
          }
          await sleep(1000);
          continue;
        }

        if (run.status === "created") {
          await this.ensureStarted(run);
          const refreshed = getRun(runId);
          if (!refreshed || refreshed.status === "blocked") {
            continue;
          }
        }

        let launched = false;
        while (activePromises.size < run.maxConcurrency) {
          const runnable = this.nextRunnableTask(run.id, activeTaskIds);
          if (!runnable) break;

          launched = true;
          activeTaskIds.add(runnable.id);
          const promise = this.runTask(run.id, runnable.id)
            .catch((error) => {
              const message = error instanceof Error ? error.message : String(error);
              this.markTaskBlocked(run.id, runnable.id, message);
              updateRun({ id: run.id, error: message, updatedAt: nowIso() });
            })
            .finally(() => {
              activePromises.delete(promise);
              activeTaskIds.delete(runnable.id);
            });
          activePromises.add(promise);
        }

        const finished = this.finalizeRunIfTerminal(run.id);
        if (finished && activePromises.size === 0) {
          return;
        }

        if (activePromises.size === 0 && !launched) {
          await sleep(1000);
        } else {
          await Promise.race(activePromises);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.markPendingTasksBlocked(runId, message);
      updateRun({
        id: runId,
        status: "blocked",
        error: message,
        finishedAt: nowIso(),
        lastHeartbeatAt: nowIso(),
        updatedAt: nowIso(),
      });
      this.emit({ runId, kind: "run.blocked", message });
    } finally {
      clearInterval(heartbeat);
      updateRun({
        id: runId,
        workerPid: null,
        lastHeartbeatAt: nowIso(),
        finishedAt: getRun(runId)?.finishedAt ?? null,
        updatedAt: nowIso(),
      });
    }
  }

  pauseRun(runId: string) {
    const run = getRun(runId);
    if (!run) return;
    updateRun({
      id: runId,
      status: resolveRunStatusForPause(run, "paused"),
      updatedAt: nowIso(),
    });
    this.emit({ runId, kind: "run.paused", message: "运行已暂停" });
  }

  resumeRun(runId: string) {
    const run = getRun(runId);
    if (!run) return;

    if (run.status === "done" || run.status === "blocked") {
      return;
    }

    const workerState = this.getWorkerState(run);
    updateRun({
      id: runId,
      status: "running",
      updatedAt: nowIso(),
    });
    this.emit({ runId, kind: "run.resumed", message: "运行已恢复" });

    if (workerState === "stale" || workerState === "idle") {
      const { pid } = this.spawnRunWorker(runId);
      updateRun({
        id: runId,
        workerPid: pid ?? null,
        updatedAt: nowIso(),
      });
    }
  }

  private async ensureStarted(run: RunRecord) {
    try {
      await ensureCleanRepo(run.repoPath);
      const branch = await getCurrentBranch(run.repoPath);
      updateRun({
        id: run.id,
        status: "running",
        baseBranch: branch,
        startedAt: run.startedAt ?? nowIso(),
        lastHeartbeatAt: nowIso(),
        updatedAt: nowIso(),
      });
      this.emit({ runId: run.id, kind: "run.running", message: "运行开始", payload: { branch } });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.markPendingTasksBlocked(run.id, message);
      updateRun({
        id: run.id,
        status: "blocked",
        error: message,
        finishedAt: nowIso(),
        updatedAt: nowIso(),
      });
      this.emit({ runId: run.id, kind: "run.blocked", message });
    }
  }

  private nextRunnableTask(runId: string, excludedTaskIds: Set<string>) {
    const tasks = listTasks(runId);
    const byId = new Map(tasks.map((task) => [task.id, task] as const));
    for (const task of tasks) {
      if (excludedTaskIds.has(task.id)) continue;

      if (task.status === "created" || task.status === "ready_to_execute") {
        if (!task.parentId) return task;
        const parent = byId.get(task.parentId);
        if (parent && parent.status === "waiting_children") {
          return task;
        }
      }

      if (task.status === "waiting_children") {
        const children = tasks.filter((item) => item.parentId === task.id);
        if (children.length > 0 && children.every((item) => item.status === "done")) {
          return task;
        }
      }
    }
    return null;
  }

  private async runTask(runId: string, taskId: string) {
    const run = getRun(runId);
    const task = getTask(taskId);
    if (!run || !task) return;

    const depthLimitReached = task.depth >= run.maxDepth;
    const tasks = listTasks(run.id);
    if (tasks.length >= run.maxTasks) {
      this.markTaskBlocked(run.id, task.id, "达到最大任务数限制");
      return;
    }

    if (task.status === "created") {
      updateTask({
        id: task.id,
        status: "decomposing",
        agentRole: "decomposer",
        startedAt: task.startedAt ?? nowIso(),
        updatedAt: nowIso(),
      });
      this.emit({ runId: run.id, taskId: task.id, kind: "task.decomposing", message: "开始拆解" });

      const splitAgentRun = this.createAgentRun(run.id, task.id, "decomposer", run.repoPath, buildPromptForSplit(task.prd, task.depth));
      const splitResult = await runOpencode(
        "decomposer",
        run.repoPath,
        buildPromptForSplit(task.prd, task.depth),
        (line, stream) =>
          this.emit({
            runId: run.id,
            taskId: task.id,
            agentRunId: splitAgentRun.id,
            role: "decomposer",
            stream,
            kind: `opencode.${stream}`,
            message: line,
          })
      );
      this.finishAgentRun(splitAgentRun.id, splitResult.code === 0 ? "completed" : "failed", splitResult.code);

      const parsed = parseJsonFromOutput(splitResult.stdout, splitSchema);
      if (!parsed || splitResult.code !== 0) {
        if (depthLimitReached) {
          await this.executeLeaf(run.id, task.id, task.acceptanceCriteria);
          return;
        }
        this.markRejected(run.id, task.id, splitResult.stderr || splitResult.stdout || "拆解失败");
        return;
      }

      if (parsed.decision === "split" && !depthLimitReached && parsed.children.length > 0) {
        this.materializeChildren(run.id, task.id, task.depth, parsed.children);
        updateTask({
          id: task.id,
          status: "waiting_children",
          acceptanceCriteria: parsed.acceptanceCriteria || task.acceptanceCriteria,
          updatedAt: nowIso(),
        });
        this.emit({
          runId: run.id,
          taskId: task.id,
          kind: "task.split",
          message: "任务已拆分为子任务",
          payload: { children: parsed.children.length },
        });
        return;
      }

      await this.executeLeaf(run.id, task.id, parsed.acceptanceCriteria || task.acceptanceCriteria);
      return;
    }

    if (task.status === "ready_to_execute") {
      await this.executeLeaf(run.id, task.id, task.acceptanceCriteria);
      return;
    }

    if (task.status === "waiting_children") {
      const childTasks = listTasks(run.id).filter((item) => item.parentId === task.id);
      if (childTasks.length > 0 && childTasks.every((item) => item.status === "done")) {
        await this.reviewTask(run.id, task.id);
      }
    }
  }

  private materializeChildren(
    runId: string,
    taskId: string,
    depth: number,
    children: { title: string; prd: string; acceptanceCriteria: string }[]
  ) {
    const createdAt = nowIso();
    children.forEach((child, index) => {
      insertTask({
        id: createId("task"),
        runId,
        parentId: taskId,
        title: child.title,
        prd: child.prd,
        acceptanceCriteria: child.acceptanceCriteria,
        status: "created",
        agentRole: "decomposer",
        depth: depth + 1,
        retryCount: 0,
        sortOrder: index,
        branchName: null,
        worktreePath: null,
        error: null,
        startedAt: null,
        finishedAt: null,
        createdAt,
        updatedAt: createdAt,
      });
    });
  }

  private async executeLeaf(runId: string, taskId: string, acceptanceCriteria: string) {
    const run = getRun(runId);
    const task = getTask(taskId);
    if (!run || !task) return;

    updateTask({
      id: task.id,
      status: "executing",
      agentRole: "executor",
      acceptanceCriteria,
      startedAt: task.startedAt ?? nowIso(),
      updatedAt: nowIso(),
    });
    this.emit({ runId: run.id, taskId: task.id, kind: "task.executing", message: "开始执行" });

    const branchName = task.branchName ?? `agentloop/${run.id}/${task.id}-${slugify(task.title)}`;
    const worktreeRoot = path.join(path.dirname(run.repoPath), ".agentloop", "worktrees", run.id);
    const worktreePath = task.worktreePath ?? path.join(worktreeRoot, task.id);
    if (!isPathInside(worktreeRoot, worktreePath)) {
      throw new Error("worktree 路径校验失败");
    }

    const reusingWorktree = fs.existsSync(worktreePath);
    if (!reusingWorktree) {
      if (task.branchName && task.branchName === branchName) {
        await this.tryDeleteBranch(run.repoPath, branchName);
      }

      await createWorktree(run.repoPath, worktreePath, branchName);
      this.emit({
        runId: run.id,
        taskId: task.id,
        kind: "task.worktree.created",
        message: "worktree 已创建",
        payload: { branchName, worktreePath },
      });
    } else {
      this.emit({
        runId: run.id,
        taskId: task.id,
        kind: "task.worktree.reused",
        message: "复用已有 worktree",
        payload: { branchName, worktreePath },
      });
    }

    updateTask({
      id: task.id,
      branchName,
      worktreePath,
      updatedAt: nowIso(),
    });

    const executeAgentRun = this.createAgentRun(run.id, task.id, "executor", worktreePath, buildPromptForExecution(task.title, task.prd, acceptanceCriteria));
    const execution = await runOpencode(
      "executor",
      worktreePath,
      buildPromptForExecution(task.title, task.prd, acceptanceCriteria),
      (line, stream) =>
        this.emit({
          runId: run.id,
          taskId: task.id,
          agentRunId: executeAgentRun.id,
          role: "executor",
          stream,
          kind: `opencode.${stream}`,
          message: line,
        })
    );
    this.finishAgentRun(executeAgentRun.id, execution.code === 0 ? "completed" : "failed", execution.code);

    if (execution.code !== 0) {
      this.markRejected(run.id, task.id, execution.stderr || execution.stdout || "执行失败");
      return;
    }

    await this.reviewTask(run.id, task.id);
  }

  private async reviewTask(runId: string, taskId: string) {
    const run = getRun(runId);
    const task = getTask(taskId);
    if (!run || !task) return;

    updateTask({
      id: task.id,
      status: "reviewing",
      agentRole: "gatekeeper",
      updatedAt: nowIso(),
    });
    this.emit({ runId: run.id, taskId: task.id, kind: "task.reviewing", message: "开始门禁验收" });

    const reviewCwd = task.worktreePath ?? run.repoPath;
    const gateAgentRun = this.createAgentRun(run.id, task.id, "gatekeeper", reviewCwd, buildPromptForGate(task.title, task.prd, task.acceptanceCriteria, run.baseBranch));
    const review = await runOpencode(
      "gatekeeper",
      reviewCwd,
      buildPromptForGate(task.title, task.prd, task.acceptanceCriteria, run.baseBranch),
      (line, stream) =>
        this.emit({
          runId: run.id,
          taskId: task.id,
          agentRunId: gateAgentRun.id,
          role: "gatekeeper",
          stream,
          kind: `gate.${stream}`,
          message: line,
        })
    );
    this.finishAgentRun(gateAgentRun.id, review.code === 0 ? "completed" : "failed", review.code);

    const parsed = parseJsonFromOutput(review.stdout, gateSchema);
    if (!parsed || review.code !== 0 || !parsed.approved) {
      this.markRejected(run.id, task.id, parsed?.summary || review.stderr || review.stdout || "门禁失败");
      return;
    }

    updateTask({ id: task.id, status: "approved", updatedAt: nowIso() });
    if (task.branchName && task.worktreePath) {
      await this.mergeTask(run.id, task.id);
      return;
    }

    this.finishAggregateTask(run.id, task.id);
  }

  private async mergeTask(runId: string, taskId: string) {
    const run = getRun(runId);
    const task = getTask(taskId);
    if (!run || !task || !task.branchName || !task.worktreePath) {
      this.markTaskBlocked(runId, taskId, "缺少 branch 或 worktree 信息");
      return;
    }

    this.emit({ runId, taskId, kind: "task.merging", message: "开始合并" });
    updateTask({ id: taskId, status: "merging", updatedAt: nowIso() });

    try {
      await mergeBranch(run.repoPath, task.branchName);
      await removeWorktree(run.repoPath, task.worktreePath);
      await deleteBranch(run.repoPath, task.branchName);
      this.removeDirectoryIfEmpty(path.dirname(task.worktreePath));
      this.removeDirectoryIfEmpty(path.dirname(path.dirname(task.worktreePath)));
      updateTask({
        id: taskId,
        status: "done",
        finishedAt: nowIso(),
        updatedAt: nowIso(),
      });
      this.emit({
        runId,
        taskId,
        kind: "task.done",
        message: "任务完成",
        payload: { branchName: task.branchName, worktreePath: task.worktreePath },
      });
      this.tryQueueParentReview(runId, task.parentId);
    } catch (error) {
      this.markTaskBlocked(runId, taskId, error instanceof Error ? error.message : String(error));
    }
  }

  private finishAggregateTask(runId: string, taskId: string) {
    const task = getTask(taskId);
    if (!task) return;
    updateTask({
      id: taskId,
      status: "done",
      finishedAt: nowIso(),
      updatedAt: nowIso(),
    });
    this.emit({ runId, taskId, kind: "task.done", message: "聚合任务验收通过" });
    this.tryQueueParentReview(runId, task.parentId);
  }

  private tryQueueParentReview(runId: string, parentId: string | null) {
    if (!parentId) return;
    const parent = getTask(parentId);
    if (!parent) return;

    const children = listTasks(runId).filter((item) => item.parentId === parent.id);
    if (children.length > 0 && children.every((item) => item.status === "done")) {
      updateTask({ id: parent.id, status: "waiting_children", updatedAt: nowIso() });
    }
  }

  private createAgentRun(runId: string, taskId: string, role: AgentRole, cwd: string, prompt: string) {
    const attempt = countAgentAttempts(runId, taskId, role) + 1;
    const record: AgentRunRecord = {
      id: createId("agentrun"),
      runId,
      taskId,
      role,
      attempt,
      cwd,
      commandJson: JSON.stringify({
        command: "opencode",
        args: getOpencodeArgs(role, cwd, prompt),
      }),
      status: "running",
      exitCode: null,
      startedAt: nowIso(),
      finishedAt: null,
    };
    insertAgentRun(record);
    this.emit({
      runId,
      taskId,
      agentRunId: record.id,
      role,
      kind: "agent.start",
      message: `${role} agent 开始执行`,
      payload: {
        attempt,
        cwd,
      },
    });
    return record;
  }

  private finishAgentRun(agentRunId: string, status: "completed" | "failed", exitCode: number) {
    const existing = getAgentRun(agentRunId);
    if (!existing) return;
    updateAgentRun({
      id: agentRunId,
      status,
      exitCode,
      finishedAt: nowIso(),
    });
    this.emit({
      runId: existing.runId,
      taskId: existing.taskId,
      agentRunId: existing.id,
      role: existing.role,
      kind: "agent.finish",
      message: `${existing.role} agent 执行结束`,
      payload: {
        status,
        exitCode,
      },
    });
  }

  private markRejected(runId: string, taskId: string, error: string) {
    const task = getTask(taskId);
    if (!task) return;
    const retryCount = task.retryCount + 1;
    const retryStatus: TaskStatus = task.agentRole === "decomposer" ? "created" : "ready_to_execute";
    const nextStatus: TaskStatus = retryCount <= 2 ? retryStatus : "blocked";
    updateTask({
      id: taskId,
      status: nextStatus,
      retryCount,
      error,
      updatedAt: nowIso(),
      finishedAt: nextStatus === "blocked" ? nowIso() : null,
    });
    this.emit({
      runId,
      taskId,
      kind: "task.rejected",
      message: error,
      payload: { retryCount, nextStatus },
    });
  }

  private async tryDeleteBranch(repoPath: string, branchName: string) {
    try {
      await deleteBranch(repoPath, branchName);
    } catch {
      // Ignore missing or in-use branches here; createWorktree will report a real problem if reuse isn't possible.
    }
  }

  private removeDirectoryIfEmpty(targetPath: string) {
    if (!fs.existsSync(targetPath)) return;
    if (!fs.statSync(targetPath).isDirectory()) return;
    if (fs.readdirSync(targetPath).length > 0) return;
    fs.rmdirSync(targetPath);
  }

  private markTaskBlocked(runId: string, taskId: string, error: string) {
    updateTask({
      id: taskId,
      status: "blocked",
      error,
      finishedAt: nowIso(),
      updatedAt: nowIso(),
    });
    this.emit({ runId, taskId, kind: "task.blocked", message: error });
  }

  private markPendingTasksBlocked(runId: string, error: string) {
    for (const task of listTasks(runId)) {
      if (task.status === "done" || task.status === "blocked") continue;
      updateTask({
        id: task.id,
        status: "blocked",
        error,
        finishedAt: nowIso(),
        updatedAt: nowIso(),
      });
      this.emit({ runId, taskId: task.id, kind: "task.blocked", message: error });
    }
  }

  private finalizeRunIfTerminal(runId: string) {
    const run = getRun(runId);
    if (!run) return true;
    const tasks = listTasks(runId);
    if (tasks.length === 0) return false;

    const allTerminal = tasks.every((task) => task.status === "done" || task.status === "blocked");
    if (!allTerminal) return false;

    const nextStatus: RunStatus = tasks.some((task) => task.status === "blocked") ? "blocked" : "done";
    updateRun({
      id: runId,
      status: nextStatus,
      finishedAt: nowIso(),
      lastHeartbeatAt: nowIso(),
      updatedAt: nowIso(),
    });
    this.emit({
      runId,
      kind: nextStatus === "done" ? "run.done" : "run.blocked",
      message: nextStatus === "done" ? "运行完成" : "运行阻塞",
    });
    return true;
  }

  getWorkerState(run: RunRecord): WorkerState {
    if (run.status === "done" || run.status === "blocked") {
      return "finished";
    }
    const heartbeatTime = parseIsoTime(run.lastHeartbeatAt);
    if (!heartbeatTime) {
      return "idle";
    }
    if (Date.now() - heartbeatTime > WORKER_STALE_MS) {
      return "stale";
    }
    return "active";
  }

  listProjects() {
    return listProjects().map((project) => this.getProjectView(project.id)).filter(Boolean) as ProjectView[];
  }

  getProjectView(projectId: string) {
    const project = getProject(projectId);
    if (!project) return null;
    const recentRuns = listRunsForProject(projectId, 20);
    return {
      ...project,
      stats: countProjectRuns(projectId),
      latestRun: recentRuns[0] ?? null,
      recentRuns,
    } satisfies ProjectView;
  }

  listRuns() {
    return listRuns();
  }

  listRunsForProject(projectId: string) {
    return listRunsForProject(projectId);
  }

  getRunView(runId: string): RunView | null {
    const run = getRun(runId);
    if (!run) return null;
    const tasks = listTasks(runId);
    return {
      ...run,
      project: run.projectId ? getProject(run.projectId) ?? null : null,
      tasks: buildTaskTree(tasks),
      events: listEvents(runId),
      counts: countTasks(runId),
    };
  }

  getRunCliReport(runId: string) {
    const runView = this.getRunView(runId);
    if (!runView) return null;
    return {
      run: runView,
      workerState: this.getWorkerState(runView),
      latestAgentRuns: listLatestAgentRuns(runId, 20),
      recentEvents: listEvents(runId, 20),
    };
  }

  getRunTree(runId: string) {
    const runView = this.getRunView(runId);
    if (!runView) return null;
    const latestByTaskId = new Map<string, AgentRunRecord>();
    for (const agentRun of listAgentRuns(runId)) {
      if (!latestByTaskId.has(agentRun.taskId)) {
        latestByTaskId.set(agentRun.taskId, agentRun);
      }
    }
    return {
      run: runView,
      latestAgentRunsByTaskId: Object.fromEntries(latestByTaskId.entries()),
    };
  }

  getRunLogs(runId: string, filter: EventFilter = {}) {
    return {
      run: getRun(runId) ?? null,
      agentRuns: listAgentRuns(runId, filter),
      events: listEventsFiltered(runId, filter),
    };
  }
}

export const orchestrator = new Orchestrator();
