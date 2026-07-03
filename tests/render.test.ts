import test from "node:test";
import assert from "node:assert/strict";
import { renderTaskTree } from "@/cli/render";
import type { TreeTask } from "@/lib/types";

test("renderTaskTree renders a nested ascii tree", () => {
  const tasks: TreeTask[] = [
    {
      id: "root",
      runId: "run1",
      parentId: null,
      title: "Root",
      prd: "prd",
      acceptanceCriteria: "ac",
      status: "done",
      agentRole: "gatekeeper",
      depth: 0,
      retryCount: 0,
      sortOrder: 0,
      branchName: null,
      worktreePath: null,
      error: null,
      startedAt: null,
      finishedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      children: [
        {
          id: "child",
          runId: "run1",
          parentId: "root",
          title: "Child",
          prd: "prd",
          acceptanceCriteria: "ac",
          status: "executing",
          agentRole: "executor",
          depth: 1,
          retryCount: 1,
          sortOrder: 0,
          branchName: "branch-a",
          worktreePath: "D:\\tmp\\wt",
          error: null,
          startedAt: null,
          finishedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          children: [],
        },
      ],
    },
  ];

  const text = renderTaskTree(tasks, {
    child: {
      id: "ag1",
      runId: "run1",
      taskId: "child",
      role: "executor",
      attempt: 1,
      cwd: "D:\\tmp",
      commandJson: "{}",
      status: "running",
      exitCode: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: null,
    },
  });

  assert.match(text, /Root \[done\] role=gatekeeper retry=0/);
  assert.match(text, /Child \[executing\] role=executor retry=1 agent=executor:running/);
  assert.match(text, /└─ Root/);
});
