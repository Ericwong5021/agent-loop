import { spawn } from "node:child_process";

export type SpawnLineCallback = (line: string, stream: "stdout" | "stderr") => void;

export type CommandResult = {
  stdout: string;
  stderr: string;
  code: number;
};

type SpawnCollectedOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  onLine?: SpawnLineCallback;
  stdinText?: string;
};

export function spawnCollected(command: string, args: string[], options: SpawnCollectedOptions = {}) {
  return new Promise<CommandResult>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        LC_ALL: "C.UTF-8",
        LANG: "C.UTF-8",
        ...options.env,
      },
    });

    let stdout = "";
    let stderr = "";
    let stdoutBuffer = "";
    let stderrBuffer = "";

    const flush = (buffer: string, stream: "stdout" | "stderr") => {
      const lines = buffer.split(/\r?\n/);
      const rest = lines.pop() ?? "";
      for (const line of lines) {
        if (line.length > 0) {
          options.onLine?.(line, stream);
        }
      }
      return rest;
    };

    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stdout += text;
      stdoutBuffer += text;
      stdoutBuffer = flush(stdoutBuffer, "stdout");
    });

    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderr += text;
      stderrBuffer += text;
      stderrBuffer = flush(stderrBuffer, "stderr");
    });

    child.on("error", reject);
    child.on("close", (code) => {
      if (stdoutBuffer.trim()) options.onLine?.(stdoutBuffer.trim(), "stdout");
      if (stderrBuffer.trim()) options.onLine?.(stderrBuffer.trim(), "stderr");
      resolve({ stdout, stderr, code: code ?? -1 });
    });

    if (options.stdinText) {
      child.stdin?.write(options.stdinText, "utf8");
      child.stdin?.end();
    } else {
      child.stdin?.end();
    }
  });
}

type DetachedSpawnResult = {
  pid: number | undefined;
};

export function spawnDetached(command: string, args: string[], cwd?: string) {
  const child = spawn(command, args, {
    cwd,
    detached: true,
    shell: false,
    stdio: "ignore",
    windowsHide: true,
    env: {
      ...process.env,
      LC_ALL: "C.UTF-8",
      LANG: "C.UTF-8",
    },
  });
  child.unref();
  return { pid: child.pid } satisfies DetachedSpawnResult;
}
