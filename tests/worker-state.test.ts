import test from "node:test";
import assert from "node:assert/strict";
import { orchestrator } from "@/lib/orchestrator";
import type { RunRecord } from "@/lib/types";

function makeRun(overrides: Partial<RunRecord>): RunRecord {
  return {
    id: "run1",
    projectId: null,
    repoPath: "D:\\repo",
    baseBranch: "main",
    prd: "prd",
    status: "running",
    maxConcurrency: 2,
    maxDepth: 5,
    maxTasks: 50,
    workerPid: 123,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: null,
    lastHeartbeatAt: new Date().toISOString(),
    error: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("getWorkerState returns active for fresh heartbeat", () => {
  const state = orchestrator.getWorkerState(makeRun({}));
  assert.equal(state, "active");
});

test("getWorkerState returns stale for old heartbeat", () => {
  const state = orchestrator.getWorkerState(
    makeRun({
      lastHeartbeatAt: "2020-01-01T00:00:00.000Z",
    })
  );
  assert.equal(state, "stale");
});

test("getWorkerState returns finished for terminal run", () => {
  const state = orchestrator.getWorkerState(
    makeRun({
      status: "done",
      finishedAt: "2026-01-01T01:00:00.000Z",
    })
  );
  assert.equal(state, "finished");
});
