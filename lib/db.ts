import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import type {
  AgentRole,
  AgentRunFilter,
  AgentRunRecord,
  EventFilter,
  EventRecord,
  ProjectRecord,
  ProjectStats,
  RunCounts,
  RunRecord,
  TaskRecord,
} from "@/lib/types";

const SCHEMA_VERSION = 3;
const rootDir = path.resolve(process.env.AGENT_LOOP_DATA_DIR ?? process.cwd(), ".agentloop");
const dbPath = path.join(rootDir, "agentloop.db");
let dbInstance: DatabaseSync | null = null;

type SqliteTableInfoRow = {
  name: string;
};

function ensureRoot() {
  fs.mkdirSync(rootDir, { recursive: true });
}

function tableExists(db: DatabaseSync, name: string) {
  const row = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) as
    | { name: string }
    | undefined;
  return !!row;
}

function columnExists(db: DatabaseSync, tableName: string, columnName: string) {
  if (!tableExists(db, tableName)) return false;
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as SqliteTableInfoRow[];
  return rows.some((row) => row.name === columnName);
}

function addColumnIfMissing(db: DatabaseSync, tableName: string, columnName: string, definition: string) {
  if (!columnExists(db, tableName, columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
}

function ensureBaseTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      repoPath TEXT NOT NULL UNIQUE,
      defaultPrd TEXT,
      defaultMaxConcurrency INTEGER NOT NULL DEFAULT 2,
      defaultMaxDepth INTEGER NOT NULL DEFAULT 5,
      defaultMaxTasks INTEGER NOT NULL DEFAULT 50,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      repoPath TEXT NOT NULL,
      baseBranch TEXT NOT NULL,
      prd TEXT NOT NULL,
      status TEXT NOT NULL,
      maxConcurrency INTEGER NOT NULL,
      maxDepth INTEGER NOT NULL,
      maxTasks INTEGER NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      runId TEXT NOT NULL,
      parentId TEXT,
      title TEXT NOT NULL,
      prd TEXT NOT NULL,
      acceptanceCriteria TEXT NOT NULL,
      status TEXT NOT NULL,
      agentRole TEXT,
      depth INTEGER NOT NULL,
      retryCount INTEGER NOT NULL,
      sortOrder INTEGER NOT NULL,
      branchName TEXT,
      worktreePath TEXT,
      error TEXT,
      startedAt TEXT,
      finishedAt TEXT,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY,
      runId TEXT NOT NULL,
      taskId TEXT NOT NULL,
      role TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      cwd TEXT NOT NULL,
      commandJson TEXT NOT NULL,
      status TEXT NOT NULL,
      exitCode INTEGER,
      startedAt TEXT NOT NULL,
      finishedAt TEXT
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      runId TEXT NOT NULL,
      taskId TEXT,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      payload TEXT,
      createdAt TEXT NOT NULL
    );
  `);
}

function migration1(db: DatabaseSync) {
  ensureBaseTables(db);
  addColumnIfMissing(db, "runs", "projectId", "TEXT");
  addColumnIfMissing(db, "runs", "workerPid", "INTEGER");
  addColumnIfMissing(db, "runs", "startedAt", "TEXT");
  addColumnIfMissing(db, "runs", "finishedAt", "TEXT");
  addColumnIfMissing(db, "runs", "lastHeartbeatAt", "TEXT");
  addColumnIfMissing(db, "runs", "error", "TEXT");

  addColumnIfMissing(db, "events", "agentRunId", "TEXT");
  addColumnIfMissing(db, "events", "role", "TEXT");
  addColumnIfMissing(db, "events", "stream", "TEXT");
}

function migration2(db: DatabaseSync) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_projects_repoPath ON projects (repoPath);
    CREATE INDEX IF NOT EXISTS idx_runs_projectId_createdAt ON runs (projectId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_runs_repoPath_createdAt ON runs (repoPath, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_tasks_runId_parentId_sortOrder ON tasks (runId, parentId, sortOrder);
    CREATE INDEX IF NOT EXISTS idx_events_runId_id ON events (runId, id);
    CREATE INDEX IF NOT EXISTS idx_events_runId_taskId ON events (runId, taskId);
    CREATE INDEX IF NOT EXISTS idx_events_runId_agentRunId ON events (runId, agentRunId);
    CREATE INDEX IF NOT EXISTS idx_agent_runs_runId_startedAt ON agent_runs (runId, startedAt DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_runs_runId_taskId_role ON agent_runs (runId, taskId, role);
  `);
}

function migration3(db: DatabaseSync) {
  db.exec(`
    UPDATE runs
    SET projectId = NULL
    WHERE projectId = '';
  `);
}

function runMigrations(db: DatabaseSync) {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  const currentVersion = row?.user_version ?? 0;
  const migrations = [migration1, migration2, migration3];
  for (let index = currentVersion; index < migrations.length; index += 1) {
    migrations[index](db);
    db.exec(`PRAGMA user_version = ${index + 1}`);
  }
  if ((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version < SCHEMA_VERSION) {
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }
}

function openDb() {
  ensureRoot();
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  runMigrations(db);
  return db;
}

function getDb() {
  if (!dbInstance) {
    dbInstance = openDb();
  }
  return dbInstance;
}

export function insertProject(project: ProjectRecord) {
  getDb().prepare(
    `INSERT INTO projects (
      id, name, repoPath, defaultPrd, defaultMaxConcurrency, defaultMaxDepth, defaultMaxTasks, createdAt, updatedAt
    ) VALUES (
      @id, @name, @repoPath, @defaultPrd, @defaultMaxConcurrency, @defaultMaxDepth, @defaultMaxTasks, @createdAt, @updatedAt
    )`
  ).run(project);
}

export function updateProject(project: Partial<ProjectRecord> & Pick<ProjectRecord, "id">) {
  const existing = getProject(project.id);
  if (!existing) return;
  const next = { ...existing, ...project };
  getDb().prepare(
    `UPDATE projects
     SET name=@name, repoPath=@repoPath, defaultPrd=@defaultPrd,
         defaultMaxConcurrency=@defaultMaxConcurrency, defaultMaxDepth=@defaultMaxDepth,
         defaultMaxTasks=@defaultMaxTasks, updatedAt=@updatedAt
     WHERE id=@id`
  ).run({
    id: next.id,
    name: next.name,
    repoPath: next.repoPath,
    defaultPrd: next.defaultPrd,
    defaultMaxConcurrency: next.defaultMaxConcurrency,
    defaultMaxDepth: next.defaultMaxDepth,
    defaultMaxTasks: next.defaultMaxTasks,
    updatedAt: next.updatedAt,
  });
}

export function getProject(id: string) {
  return getDb().prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as ProjectRecord | undefined;
}

export function getProjectByRepoPath(repoPath: string) {
  return getDb().prepare(`SELECT * FROM projects WHERE repoPath = ?`).get(repoPath) as ProjectRecord | undefined;
}

export function listProjects() {
  return getDb().prepare(`SELECT * FROM projects ORDER BY createdAt DESC`).all() as ProjectRecord[];
}

export function linkLegacyRunsToProject(projectId: string, repoPath: string) {
  const result = getDb()
    .prepare(`UPDATE runs SET projectId = ? WHERE projectId IS NULL AND repoPath = ?`)
    .run(projectId, repoPath);
  return Number(result.changes ?? 0);
}

export function insertRun(run: RunRecord) {
  getDb().prepare(
    `INSERT INTO runs (
      id, projectId, repoPath, baseBranch, prd, status, maxConcurrency, maxDepth, maxTasks,
      workerPid, startedAt, finishedAt, lastHeartbeatAt, error, createdAt, updatedAt
    ) VALUES (
      @id, @projectId, @repoPath, @baseBranch, @prd, @status, @maxConcurrency, @maxDepth, @maxTasks,
      @workerPid, @startedAt, @finishedAt, @lastHeartbeatAt, @error, @createdAt, @updatedAt
    )`
  ).run(run);
}

export function updateRun(run: Partial<RunRecord> & Pick<RunRecord, "id">) {
  const existing = getRun(run.id);
  if (!existing) return;
  const next = { ...existing, ...run };
  getDb().prepare(
    `UPDATE runs
     SET projectId=@projectId, repoPath=@repoPath, baseBranch=@baseBranch, prd=@prd, status=@status,
         maxConcurrency=@maxConcurrency, maxDepth=@maxDepth, maxTasks=@maxTasks, workerPid=@workerPid,
         startedAt=@startedAt, finishedAt=@finishedAt, lastHeartbeatAt=@lastHeartbeatAt, error=@error,
         updatedAt=@updatedAt
     WHERE id=@id`
  ).run({
    id: next.id,
    projectId: next.projectId,
    repoPath: next.repoPath,
    baseBranch: next.baseBranch,
    prd: next.prd,
    status: next.status,
    maxConcurrency: next.maxConcurrency,
    maxDepth: next.maxDepth,
    maxTasks: next.maxTasks,
    workerPid: next.workerPid,
    startedAt: next.startedAt,
    finishedAt: next.finishedAt,
    lastHeartbeatAt: next.lastHeartbeatAt,
    error: next.error,
    updatedAt: next.updatedAt,
  });
}

export function getRun(id: string) {
  return getDb().prepare(`SELECT * FROM runs WHERE id = ?`).get(id) as RunRecord | undefined;
}

export function listRuns() {
  return getDb().prepare(`SELECT * FROM runs ORDER BY createdAt DESC`).all() as RunRecord[];
}

export function listRunsForProject(projectId: string, limit?: number) {
  if (typeof limit === "number") {
    return getDb()
      .prepare(`SELECT * FROM runs WHERE projectId = ? ORDER BY createdAt DESC LIMIT ?`)
      .all(projectId, limit) as RunRecord[];
  }
  return getDb().prepare(`SELECT * FROM runs WHERE projectId = ? ORDER BY createdAt DESC`).all(projectId) as RunRecord[];
}

export function insertTask(task: TaskRecord) {
  getDb().prepare(
    `INSERT INTO tasks (
      id, runId, parentId, title, prd, acceptanceCriteria, status, agentRole, depth,
      retryCount, sortOrder, branchName, worktreePath, error, startedAt, finishedAt, createdAt, updatedAt
    ) VALUES (
      @id, @runId, @parentId, @title, @prd, @acceptanceCriteria, @status, @agentRole, @depth,
      @retryCount, @sortOrder, @branchName, @worktreePath, @error, @startedAt, @finishedAt, @createdAt, @updatedAt
    )`
  ).run(task);
}

export function updateTask(task: Partial<TaskRecord> & Pick<TaskRecord, "id">) {
  const existing = getTask(task.id);
  if (!existing) return;
  const next = { ...existing, ...task };
  getDb().prepare(
    `UPDATE tasks
     SET parentId=@parentId, title=@title, prd=@prd, acceptanceCriteria=@acceptanceCriteria,
         status=@status, agentRole=@agentRole, depth=@depth, retryCount=@retryCount,
         sortOrder=@sortOrder, branchName=@branchName, worktreePath=@worktreePath, error=@error,
         startedAt=@startedAt, finishedAt=@finishedAt, updatedAt=@updatedAt
     WHERE id=@id`
  ).run({
    id: next.id,
    parentId: next.parentId,
    title: next.title,
    prd: next.prd,
    acceptanceCriteria: next.acceptanceCriteria,
    status: next.status,
    agentRole: next.agentRole,
    depth: next.depth,
    retryCount: next.retryCount,
    sortOrder: next.sortOrder,
    branchName: next.branchName,
    worktreePath: next.worktreePath,
    error: next.error,
    startedAt: next.startedAt,
    finishedAt: next.finishedAt,
    updatedAt: next.updatedAt,
  });
}

export function getTask(id: string) {
  return getDb().prepare(`SELECT * FROM tasks WHERE id = ?`).get(id) as TaskRecord | undefined;
}

export function listTasks(runId: string) {
  return getDb()
    .prepare(`SELECT * FROM tasks WHERE runId = ? ORDER BY depth, sortOrder, createdAt`)
    .all(runId) as TaskRecord[];
}

export function insertAgentRun(agentRun: AgentRunRecord) {
  getDb().prepare(
    `INSERT INTO agent_runs (
      id, runId, taskId, role, attempt, cwd, commandJson, status, exitCode, startedAt, finishedAt
    ) VALUES (
      @id, @runId, @taskId, @role, @attempt, @cwd, @commandJson, @status, @exitCode, @startedAt, @finishedAt
    )`
  ).run(agentRun);
}

export function updateAgentRun(agentRun: Partial<AgentRunRecord> & Pick<AgentRunRecord, "id">) {
  const existing = getAgentRun(agentRun.id);
  if (!existing) return;
  const next = { ...existing, ...agentRun };
  getDb().prepare(
    `UPDATE agent_runs
     SET runId=@runId, taskId=@taskId, role=@role, attempt=@attempt, cwd=@cwd,
         commandJson=@commandJson, status=@status, exitCode=@exitCode, startedAt=@startedAt, finishedAt=@finishedAt
     WHERE id=@id`
  ).run({
    id: next.id,
    runId: next.runId,
    taskId: next.taskId,
    role: next.role,
    attempt: next.attempt,
    cwd: next.cwd,
    commandJson: next.commandJson,
    status: next.status,
    exitCode: next.exitCode,
    startedAt: next.startedAt,
    finishedAt: next.finishedAt,
  });
}

export function getAgentRun(id: string) {
  return getDb().prepare(`SELECT * FROM agent_runs WHERE id = ?`).get(id) as AgentRunRecord | undefined;
}

export function countAgentAttempts(runId: string, taskId: string, role: AgentRole) {
  const row = getDb()
    .prepare(`SELECT COUNT(*) as count FROM agent_runs WHERE runId = ? AND taskId = ? AND role = ?`)
    .get(runId, taskId, role) as { count: number };
  return row.count ?? 0;
}

export function listAgentRuns(runId: string, filter: AgentRunFilter = {}) {
  const clauses = ["runId = ?"];
  const params: Array<string> = [runId];
  if (filter.taskId) {
    clauses.push("taskId = ?");
    params.push(filter.taskId);
  }
  if (filter.agentRunId) {
    clauses.push("id = ?");
    params.push(filter.agentRunId);
  }
  if (filter.role) {
    clauses.push("role = ?");
    params.push(filter.role);
  }

  return getDb()
    .prepare(`SELECT * FROM agent_runs WHERE ${clauses.join(" AND ")} ORDER BY startedAt DESC`)
    .all(...params) as AgentRunRecord[];
}

export function listLatestAgentRuns(runId: string, limit = 20) {
  return getDb()
    .prepare(`SELECT * FROM agent_runs WHERE runId = ? ORDER BY startedAt DESC LIMIT ?`)
    .all(runId, limit) as AgentRunRecord[];
}

export function insertEvent(event: Omit<EventRecord, "id">) {
  getDb().prepare(
    `INSERT INTO events (
      runId, taskId, agentRunId, role, stream, kind, message, payload, createdAt
    ) VALUES (
      @runId, @taskId, @agentRunId, @role, @stream, @kind, @message, @payload, @createdAt
    )`
  ).run(event);
}

export function listEvents(runId: string, limit?: number) {
  if (typeof limit === "number") {
    return getDb()
      .prepare(`SELECT * FROM events WHERE runId = ? ORDER BY id DESC LIMIT ?`)
      .all(runId, limit)
      .reverse() as EventRecord[];
  }

  return getDb().prepare(`SELECT * FROM events WHERE runId = ? ORDER BY id ASC`).all(runId) as EventRecord[];
}

export function listEventsFiltered(runId: string, filter: EventFilter = {}) {
  const clauses = ["runId = ?"];
  const params: Array<string | number> = [runId];
  if (filter.taskId) {
    clauses.push("taskId = ?");
    params.push(filter.taskId);
  }
  if (filter.agentRunId) {
    clauses.push("agentRunId = ?");
    params.push(filter.agentRunId);
  }
  if (filter.role) {
    clauses.push("role = ?");
    params.push(filter.role);
  }
  if (filter.stream) {
    clauses.push("stream = ?");
    params.push(filter.stream);
  }
  if (typeof filter.afterId === "number") {
    clauses.push("id > ?");
    params.push(filter.afterId);
  }

  const orderBy = typeof filter.limit === "number" ? "ORDER BY id DESC LIMIT ?" : "ORDER BY id ASC";
  if (typeof filter.limit === "number") {
    params.push(filter.limit);
    return getDb()
      .prepare(`SELECT * FROM events WHERE ${clauses.join(" AND ")} ${orderBy}`)
      .all(...params)
      .reverse() as EventRecord[];
  }

  return getDb()
    .prepare(`SELECT * FROM events WHERE ${clauses.join(" AND ")} ${orderBy}`)
    .all(...params) as EventRecord[];
}

export function listEventsAfter(runId: string, lastId: number) {
  return listEventsFiltered(runId, { afterId: lastId });
}

export function countTasks(runId: string): RunCounts {
  const row = getDb()
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN status IN ('decomposing', 'executing', 'reviewing', 'merging') THEN 1 ELSE 0 END) as running,
         SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) as blocked,
         SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) as done,
         SUM(CASE WHEN status = 'ready_to_execute' THEN 1 ELSE 0 END) as ready
       FROM tasks WHERE runId = ?`
    )
    .get(runId) as { total: number; running: number; blocked: number; done: number; ready: number };
  return {
    total: row.total ?? 0,
    running: row.running ?? 0,
    blocked: row.blocked ?? 0,
    done: row.done ?? 0,
    ready: row.ready ?? 0,
  };
}

export function countProjectRuns(projectId: string): ProjectStats {
  const row = getDb()
    .prepare(
      `SELECT
         COUNT(*) as totalRuns,
         SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) as runningRuns,
         SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) as blockedRuns,
         SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) as doneRuns
       FROM runs
       WHERE projectId = ?`
    )
    .get(projectId) as ProjectStats;
  return {
    totalRuns: row.totalRuns ?? 0,
    runningRuns: row.runningRuns ?? 0,
    blockedRuns: row.blockedRuns ?? 0,
    doneRuns: row.doneRuns ?? 0,
  };
}

export function clearRunData(runId: string) {
  getDb().prepare(`DELETE FROM events WHERE runId = ?`).run(runId);
  getDb().prepare(`DELETE FROM agent_runs WHERE runId = ?`).run(runId);
  getDb().prepare(`DELETE FROM tasks WHERE runId = ?`).run(runId);
  getDb().prepare(`DELETE FROM runs WHERE id = ?`).run(runId);
}

export { dbPath, rootDir as dataRootDir, SCHEMA_VERSION };
