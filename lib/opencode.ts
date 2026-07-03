import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentRole } from "@/lib/types";
import type { SpawnLineCallback } from "@/lib/process";
import { spawnCollected } from "@/lib/process";

export type AgentRunResult = {
  stdout: string;
  stderr: string;
  code: number;
};

function getAgentName(agent: AgentRole) {
  if (agent === "executor") return "build";
  return "plan";
}

export function getOpencodeArgs(agent: AgentRole, cwd: string, prompt: string) {
  return [
    "run",
    "--agent",
    getAgentName(agent),
    "--format",
    "json",
    "--dir",
    cwd,
    "--dangerously-skip-permissions",
    prompt,
  ];
}

export function buildPromptForSplit(prd: string, depth: number) {
  return [
    "You are a task decomposition agent for a Windows-local engineering orchestrator.",
    "Return strict JSON only with the shape:",
    '{ "decision": "split" | "execute", "reason": string, "acceptanceCriteria": string, "children": [{ "title": string, "prd": string, "acceptanceCriteria": string }] }',
    `Current depth: ${depth}. If the task is already simple, clear, and no longer worth splitting, choose execute.`,
    "Do not include markdown fences.",
    "Task PRD:",
    prd,
  ].join("\n\n");
}

export function buildPromptForExecution(taskTitle: string, prd: string, acceptanceCriteria: string) {
  return [
    "You are the execution agent in a Windows-local agent loop.",
    "Implement only the requested task in the current repository checkout.",
    "End with a concise JSON summary of what changed, tests run, and any remaining risks.",
    `Task: ${taskTitle}`,
    `Acceptance criteria: ${acceptanceCriteria}`,
    "PRD:",
    prd,
  ].join("\n\n");
}

export function buildPromptForGate(taskTitle: string, prd: string, acceptanceCriteria: string, baseBranch: string) {
  return [
    "You are the gatekeeper agent for a Windows-local engineering workflow.",
    "Evaluate the current checkout against the task PRD and acceptance criteria.",
    `The current checkout is a task worktree branch that will be merged into ${baseBranch} by the orchestrator after approval.`,
    `Do not reject the task only because the current checkout is not ${baseBranch}; focus on whether the changes are ready to merge and satisfy the acceptance criteria once merged.`,
    "Return strict JSON only with the shape:",
    '{ "approved": boolean, "summary": string, "failedCriteria": string[], "requiredFixes": string[], "suggestedTests": string[] }',
    `Task: ${taskTitle}`,
    `Acceptance criteria: ${acceptanceCriteria}`,
    "PRD:",
    prd,
  ].join("\n\n");
}

export async function runOpencode(
  agent: AgentRole,
  cwd: string,
  prompt: string,
  onLine?: SpawnLineCallback
): Promise<AgentRunResult> {
  const args = getOpencodeArgs(agent, cwd, prompt);
  return spawnCollected("opencode", args, { cwd, onLine });
}

export async function getOpencodeVersion() {
  const result = await spawnCollected("opencode", ["--version"]);
  if (result.code !== 0) {
    throw new Error(result.stderr || result.stdout || "opencode --version failed");
  }
  return result.stdout.trim();
}

export async function listOpencodeAgents() {
  const result = await spawnCollected("opencode", ["agent", "list"]);
  if (result.code !== 0) {
    throw new Error(result.stderr || result.stdout || "opencode agent list failed");
  }
  return result.stdout.trim();
}

async function ensureDoctorCwd(cwd?: string) {
  if (cwd) {
    if (!fs.existsSync(cwd)) {
      throw new Error(`doctor cwd 不存在: ${cwd}`);
    }
    return cwd;
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-loop-opencode-"));
  return tempDir;
}

export async function smokeTestOpencode(cwd?: string) {
  const doctorCwd = await ensureDoctorCwd(cwd);
  const version = await getOpencodeVersion();
  const agents = await listOpencodeAgents();

  const tests = [
    {
      name: "plan",
      role: "decomposer" as const,
      prompt: 'Reply with strict JSON only: {"ok":true,"agent":"plan"}. Do not edit files or use tools.',
    },
    {
      name: "build",
      role: "executor" as const,
      prompt: 'Reply with strict JSON only: {"ok":true,"agent":"build"}. Do not edit files or use tools.',
    },
  ];

  const smokeTests = [];
  for (const test of tests) {
    const result = await runOpencode(test.role, doctorCwd, test.prompt);
    smokeTests.push({
      name: test.name,
      ok: result.code === 0,
      code: result.code,
      stdout: result.stdout.trim(),
      stderr: result.stderr.trim(),
    });
  }

  return {
    ok: smokeTests.every((test) => test.ok),
    version,
    agents,
    cwd: doctorCwd,
    smokeTests,
  };
}
