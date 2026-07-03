export type RunStatus = "created" | "running" | "paused" | "blocked" | "done";

export type TaskStatus =
  | "created"
  | "decomposing"
  | "waiting_children"
  | "ready_to_execute"
  | "executing"
  | "reviewing"
  | "approved"
  | "rejected"
  | "merging"
  | "merged"
  | "cleaned"
  | "done"
  | "blocked";

export type AgentRole = "decomposer" | "executor" | "gatekeeper";

export type AgentRunStatus = "running" | "completed" | "failed";

export type WorkerState = "idle" | "active" | "stale" | "finished";

export type ProjectRecord = {
  id: string;
  name: string;
  repoPath: string;
  defaultPrd: string | null;
  defaultMaxConcurrency: number;
  defaultMaxDepth: number;
  defaultMaxTasks: number;
  createdAt: string;
  updatedAt: string;
};

export type TaskRecord = {
  id: string;
  runId: string;
  parentId: string | null;
  title: string;
  prd: string;
  acceptanceCriteria: string;
  status: TaskStatus;
  agentRole: AgentRole | null;
  depth: number;
  retryCount: number;
  sortOrder: number;
  branchName: string | null;
  worktreePath: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type RunRecord = {
  id: string;
  projectId: string | null;
  repoPath: string;
  baseBranch: string;
  prd: string;
  status: RunStatus;
  maxConcurrency: number;
  maxDepth: number;
  maxTasks: number;
  workerPid: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastHeartbeatAt: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AgentRunRecord = {
  id: string;
  runId: string;
  taskId: string;
  role: AgentRole;
  attempt: number;
  cwd: string;
  commandJson: string;
  status: AgentRunStatus;
  exitCode: number | null;
  startedAt: string;
  finishedAt: string | null;
};

export type EventRecord = {
  id: number;
  runId: string;
  taskId: string | null;
  agentRunId: string | null;
  role: AgentRole | null;
  stream: "stdout" | "stderr" | null;
  kind: string;
  message: string;
  payload: string | null;
  createdAt: string;
};

export type TreeTask = TaskRecord & {
  children: TreeTask[];
};

export type RunCounts = {
  total: number;
  running: number;
  blocked: number;
  done: number;
  ready: number;
};

export type RunView = RunRecord & {
  project: ProjectRecord | null;
  tasks: TreeTask[];
  events: EventRecord[];
  counts: RunCounts;
};

export type ProjectStats = {
  totalRuns: number;
  runningRuns: number;
  blockedRuns: number;
  doneRuns: number;
};

export type ProjectView = ProjectRecord & {
  stats: ProjectStats;
  latestRun: RunRecord | null;
  recentRuns: RunRecord[];
};

export type AgentRunFilter = {
  taskId?: string;
  agentRunId?: string;
  role?: AgentRole;
};

export type EventFilter = AgentRunFilter & {
  stream?: "stdout" | "stderr";
  afterId?: number;
  limit?: number;
};
