import fs from "node:fs";
import path from "node:path";
import { spawnCollected } from "@/lib/process";

export function normalizeWindowsPath(input: string) {
  return path.resolve(input);
}

export async function runGit(args: string[], cwd?: string) {
  return spawnCollected("git", args, { cwd });
}

export async function gitStatusPorcelain(repoPath: string) {
  const result = await runGit(["-C", repoPath, "status", "--porcelain"], repoPath);
  if (result.code !== 0) {
    throw new Error(result.stderr || "git status failed");
  }
  return result.stdout.trim();
}

export async function ensureCleanRepo(repoPath: string) {
  const status = await gitStatusPorcelain(repoPath);
  if (status.length > 0) {
    throw new Error(`目标仓库不是 clean 状态: ${status.split(/\r?\n/)[0]}`);
  }
}

export async function getCurrentBranch(repoPath: string) {
  const result = await runGit(["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"], repoPath);
  if (result.code !== 0) {
    throw new Error(result.stderr || "git rev-parse failed");
  }
  return result.stdout.trim();
}

export async function createWorktree(repoPath: string, worktreePath: string, branchName: string) {
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  const result = await runGit(["-C", repoPath, "worktree", "add", "-b", branchName, worktreePath], repoPath);
  if (result.code !== 0) {
    throw new Error(result.stderr || "git worktree add failed");
  }
}

export async function mergeBranch(repoPath: string, branchName: string) {
  const result = await runGit(["-C", repoPath, "merge", "--no-ff", branchName], repoPath);
  if (result.code !== 0) {
    throw new Error(result.stderr || "git merge failed");
  }
}

export async function removeWorktree(repoPath: string, worktreePath: string) {
  const result = await runGit(["-C", repoPath, "worktree", "remove", worktreePath, "--force"], repoPath);
  if (result.code !== 0) {
    throw new Error(result.stderr || "git worktree remove failed");
  }
}

export async function deleteBranch(repoPath: string, branchName: string) {
  const result = await runGit(["-C", repoPath, "branch", "-D", branchName], repoPath);
  if (result.code !== 0) {
    throw new Error(result.stderr || "git branch delete failed");
  }
}

export async function initGitRepository(repoPath: string) {
  fs.mkdirSync(repoPath, { recursive: true });
  const initResult = await runGit(["init", "-b", "main", repoPath]);
  if (initResult.code !== 0) {
    throw new Error(initResult.stderr || initResult.stdout || "git init failed");
  }

  const commitResult = await runGit(["-C", repoPath, "commit", "--allow-empty", "-m", "Initial commit"], repoPath);
  if (commitResult.code !== 0) {
    throw new Error(commitResult.stderr || commitResult.stdout || "git initial commit failed");
  }
}

export function ensureCreatableRepoDirectory(repoPath: string) {
  if (!fs.existsSync(repoPath)) {
    return;
  }

  const stat = fs.statSync(repoPath);
  if (!stat.isDirectory()) {
    throw new Error(`目标路径不是目录: ${repoPath}`);
  }

  const entries = fs.readdirSync(repoPath);
  if (entries.length > 0 && !entries.every((entry) => entry === ".git")) {
    throw new Error(`目录不是空目录，无法使用 --init: ${repoPath}`);
  }
}

export function ensureExistingGitRepo(repoPath: string) {
  const gitDir = path.join(repoPath, ".git");
  if (!fs.existsSync(repoPath)) {
    throw new Error(`目标仓库不存在: ${repoPath}`);
  }
  if (!fs.existsSync(gitDir)) {
    throw new Error(`目标路径不是 git 仓库: ${repoPath}`);
  }
}

export function isPathInside(parent: string, child: string) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
