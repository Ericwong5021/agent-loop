#!/usr/bin/env node
import { orchestrator } from "@/lib/orchestrator";

async function main() {
  const [command, runId] = process.argv.slice(2);
  if (command !== "run-worker" || !runId) {
    throw new Error("usage: worker run-worker <runId>");
  }
  await orchestrator.processRun(runId);
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
