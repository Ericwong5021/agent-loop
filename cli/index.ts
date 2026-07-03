#!/usr/bin/env node
import fs from "node:fs";
import { Command, InvalidArgumentError } from "commander";

function parseInteger(value: string) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    throw new InvalidArgumentError(`invalid integer: ${value}`);
  }
  return parsed;
}

function printJson(value: unknown) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function readOptionalPrd(prd?: string, prdFile?: string) {
  if (prd && prdFile) {
    throw new Error("不能同时传 --prd 和 --prd-file");
  }
  if (prdFile) {
    return fs.readFileSync(prdFile, "utf8");
  }
  return prd ?? null;
}

async function followRunLogs(
  runId: string,
  filter: {
    taskId?: string;
    agentRunId?: string;
    role?: "decomposer" | "executor" | "gatekeeper";
    stream?: "stdout" | "stderr";
  }
) {
  const { listEventsFiltered } = await import("@/lib/db");
  let lastSeenId = 0;
  const initialEvents = listEventsFiltered(runId, filter);
  for (const event of initialEvents) {
    lastSeenId = Math.max(lastSeenId, event.id);
    process.stdout.write(`${JSON.stringify(event)}\n`);
  }

  while (true) {
    const nextEvents = listEventsFiltered(runId, { ...filter, afterId: lastSeenId });
    for (const event of nextEvents) {
      lastSeenId = Math.max(lastSeenId, event.id);
      process.stdout.write(`${JSON.stringify(event)}\n`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

const program = new Command();
program.name("agent-loop").description("AgentLoop local CLI");

const project = program.command("project").description("project commands");

project
  .command("create")
  .requiredOption("--name <name>")
  .requiredOption("--repo <path>")
  .option("--prd <text>")
  .option("--prd-file <file>")
  .option("--max-concurrency <number>", "default max concurrency", parseInteger)
  .option("--max-depth <number>", "default max depth", parseInteger)
  .option("--max-tasks <number>", "default max tasks", parseInteger)
  .option("--init")
  .action(async (options) => {
    const { orchestrator } = await import("@/lib/orchestrator");
    const result = await orchestrator.createProject({
      name: options.name,
      repoPath: options.repo,
      defaultPrd: readOptionalPrd(options.prd, options.prdFile),
      defaultMaxConcurrency: options.maxConcurrency,
      defaultMaxDepth: options.maxDepth,
      defaultMaxTasks: options.maxTasks,
      init: Boolean(options.init),
    });
    printJson(result);
  });

project
  .command("list")
  .option("--json")
  .action(async () => {
    const { orchestrator } = await import("@/lib/orchestrator");
    printJson(orchestrator.listProjects());
  });

project
  .command("show")
  .argument("<projectId>")
  .option("--json")
  .action(async (projectId) => {
    const { orchestrator } = await import("@/lib/orchestrator");
    const view = orchestrator.getProjectView(projectId);
    if (!view) {
      throw new Error(`project not found: ${projectId}`);
    }
    const latestRunWorkerState = view.latestRun ? orchestrator.getWorkerState(view.latestRun) : null;
    printJson({
      project: view,
      latestRunWorkerState,
    });
  });

project
  .command("tree")
  .argument("<projectId>")
  .option("--run <runId>")
  .option("--latest")
  .option("--json")
  .action(async (projectId, options) => {
    const { orchestrator } = await import("@/lib/orchestrator");
    const projectView = orchestrator.getProjectView(projectId);
    if (!projectView) {
      throw new Error(`project not found: ${projectId}`);
    }
    const runId = options.run ?? projectView.latestRun?.id;
    if (!runId) {
      throw new Error("project has no runs");
    }
    const tree = orchestrator.getRunTree(runId);
    if (!tree) {
      throw new Error(`run not found: ${runId}`);
    }
    if (options.json) {
      printJson(tree);
      return;
    }
    const { renderTaskTree } = await import("@/cli/render");
    process.stdout.write(`${renderTaskTree(tree.run.tasks, tree.latestAgentRunsByTaskId)}\n`);
  });

const run = program.command("run").description("run commands");

run
  .command("start")
  .argument("<projectId>")
  .option("--prd <text>")
  .option("--prd-file <file>")
  .option("--max-concurrency <number>", "run max concurrency", parseInteger)
  .option("--max-depth <number>", "run max depth", parseInteger)
  .option("--max-tasks <number>", "run max tasks", parseInteger)
  .action(async (projectId, options) => {
    const { orchestrator } = await import("@/lib/orchestrator");
    const result = await orchestrator.startRun({
      projectId,
      prd: readOptionalPrd(options.prd, options.prdFile) ?? undefined,
      maxConcurrency: options.maxConcurrency,
      maxDepth: options.maxDepth,
      maxTasks: options.maxTasks,
    });
    printJson(result);
  });

run
  .command("list")
  .argument("<projectId>")
  .option("--json")
  .action(async (projectId) => {
    const { orchestrator } = await import("@/lib/orchestrator");
    const runs = orchestrator.listRunsForProject(projectId).map((item) => ({
      ...item,
      workerState: orchestrator.getWorkerState(item),
    }));
    printJson(runs);
  });

run
  .command("show")
  .argument("<runId>")
  .option("--json")
  .action(async (runId) => {
    const { orchestrator } = await import("@/lib/orchestrator");
    const report = orchestrator.getRunCliReport(runId);
    if (!report) {
      throw new Error(`run not found: ${runId}`);
    }
    printJson(report);
  });

run
  .command("tree")
  .argument("<runId>")
  .option("--json")
  .action(async (runId, options) => {
    const { orchestrator } = await import("@/lib/orchestrator");
    const tree = orchestrator.getRunTree(runId);
    if (!tree) {
      throw new Error(`run not found: ${runId}`);
    }
    if (options.json) {
      printJson(tree);
      return;
    }
    const { renderTaskTree } = await import("@/cli/render");
    process.stdout.write(`${renderTaskTree(tree.run.tasks, tree.latestAgentRunsByTaskId)}\n`);
  });

run
  .command("logs")
  .argument("<runId>")
  .option("--task-id <taskId>")
  .option("--agent-run-id <agentRunId>")
  .option("--role <role>")
  .option("--stream <stream>")
  .option("--follow")
  .option("--json")
  .action(async (runId, options) => {
    const { orchestrator } = await import("@/lib/orchestrator");
    const filter = {
      taskId: options.taskId,
      agentRunId: options.agentRunId,
      role: options.role,
      stream: options.stream,
    } as const;
    if (options.follow) {
      await followRunLogs(runId, filter);
      return;
    }
    printJson(orchestrator.getRunLogs(runId, filter));
  });

const doctor = program.command("doctor").description("environment checks");

doctor
  .command("opencode")
  .option("--cwd <path>")
  .option("--json")
  .action(async (options) => {
    const { smokeTestOpencode } = await import("@/lib/opencode");
    printJson(await smokeTestOpencode(options.cwd));
  });

program.exitOverride();

async function main() {
  try {
    await program.parseAsync(process.argv);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error) {
      const code = String((error as { code?: string }).code ?? "");
      if (code === "commander.helpDisplayed") {
        process.exit(0);
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${JSON.stringify({ error: message })}\n`);
    process.exit(1);
  }
}

void main();
