"use client";

import { useEffect, useMemo, useState } from "react";
import { TreeView } from "@/components/TreeView";
import type { RunView } from "@/lib/types";

type RunsResponse = { runs: RunView[] };

const emptyForm = {
  repoPath: "",
  prd: "",
  maxConcurrency: 2,
};

export default function AgentLoopApp() {
  const [runs, setRuns] = useState<RunView[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [form, setForm] = useState(emptyForm);
  const [busy, setBusy] = useState(false);

  const selectedRun = useMemo(() => runs.find((run) => run.id === selectedRunId) ?? null, [runs, selectedRunId]);
  const selectedTask = useMemo(() => {
    if (!selectedRun) return null;
    const stack = [...selectedRun.tasks];
    while (stack.length) {
      const current = stack.shift()!;
      if (current.id === selectedTaskId) return current;
      stack.unshift(...current.children);
    }
    return null;
  }, [selectedRun, selectedTaskId]);

  async function refreshRuns() {
    const response = await fetch("/api/runs", { cache: "no-store" });
    const data = (await response.json()) as RunsResponse;
    setRuns(data.runs);
    if (!selectedRunId && data.runs[0]) {
      setSelectedRunId(data.runs[0].id);
      setSelectedTaskId(data.runs[0].tasks[0]?.id ?? null);
    }
  }

  async function refreshRun(id: string) {
    const response = await fetch(`/api/runs/${id}`, { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as { run: RunView };
    setRuns((current) => {
      const next = current.filter((run) => run.id !== id);
      next.unshift(data.run);
      return next;
    });
  }

  useEffect(() => {
    void refreshRuns();
  }, []);

  useEffect(() => {
    if (!selectedRunId) return;
    const source = new EventSource(`/api/runs/${selectedRunId}/events`);
    source.onmessage = () => void refreshRun(selectedRunId);
    return () => source.close();
  }, [selectedRunId]);

  useEffect(() => {
    if (!selectedRunId) return;
    const interval = setInterval(() => void refreshRun(selectedRunId), 3000);
    return () => clearInterval(interval);
  }, [selectedRunId]);

  async function createRun() {
    setBusy(true);
    try {
      const response = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoPath: form.repoPath,
          prd: form.prd,
          maxConcurrency: form.maxConcurrency,
        }),
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      await refreshRuns();
    } finally {
      setBusy(false);
    }
  }

  async function togglePauseResume() {
    if (!selectedRun) return;
    const endpoint = selectedRun.status === "paused" ? "resume" : "pause";
    await fetch(`/api/runs/${selectedRun.id}/${endpoint}`, { method: "POST" });
    await refreshRun(selectedRun.id);
  }

  const stats = selectedRun?.counts ?? { total: 0, running: 0, blocked: 0, done: 0, ready: 0 };
  const recentEvents = selectedRun?.events.slice(-20).reverse() ?? [];
  const fullEvents = selectedRun?.events ?? [];

  function renderEventPayload(payload: string | null) {
    if (!payload) return null;
    return <pre>{payload}</pre>;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>AgentLoop Windows MVP</h1>
          <p>树形 PRD 拆解、opencode 执行、门禁验收、自动 merge 的本地调度台。</p>
        </div>
        <div className="top-stats">
          <div className="stat">
            <span className="label">Tasks</span>
            <strong>{stats.total}</strong>
          </div>
          <div className="stat">
            <span className="label">Running</span>
            <strong>{stats.running}</strong>
          </div>
          <div className="stat">
            <span className="label">Blocked</span>
            <strong>{stats.blocked}</strong>
          </div>
          <div className="stat">
            <span className="label">Done</span>
            <strong>{stats.done}</strong>
          </div>
        </div>
      </header>

      <main className="content">
        <section className="panel">
          <div className="panel-header">
            <h2>新建运行</h2>
            <p className="muted">输入 Windows 目标仓库路径和 PRD，系统会开始递归任务树。</p>
          </div>
          <div className="panel-body">
            <div className="form-grid">
              <div className="field">
                <label>目标仓库路径</label>
                <input
                  value={form.repoPath}
                  onChange={(event) => setForm((current) => ({ ...current, repoPath: event.target.value }))}
                  placeholder="D:\\path\\to\\target-repo"
                />
              </div>
              <div className="field">
                <label>PRD</label>
                <textarea
                  value={form.prd}
                  onChange={(event) => setForm((current) => ({ ...current, prd: event.target.value }))}
                  placeholder="描述开发目标、拆解约束和最终验收标准..."
                />
              </div>
              <div className="field">
                <label>并发数</label>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={form.maxConcurrency}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, maxConcurrency: Number(event.target.value) || 1 }))
                  }
                />
              </div>
              <div className="actions">
                <button type="button" className="btn" onClick={() => void createRun()} disabled={busy}>
                  {busy ? "创建中..." : "启动运行"}
                </button>
                <button type="button" className="btn secondary" onClick={() => void refreshRuns()}>
                  刷新
                </button>
                <button
                  type="button"
                  className="btn secondary"
                  onClick={() => void togglePauseResume()}
                  disabled={!selectedRun}
                >
                  {selectedRun?.status === "paused" ? "继续" : "暂停"}
                </button>
              </div>
            </div>
          </div>

          <div className="panel-header" style={{ borderTop: "1px solid var(--line)" }}>
            <h2>运行列表</h2>
          </div>
          <div className="panel-body" style={{ display: "grid", gap: 10 }}>
            {runs.map((run) => (
              <button
                key={run.id}
                type="button"
                className={`node-card ${selectedRunId === run.id ? "selected" : ""}`}
                onClick={() => {
                  setSelectedRunId(run.id);
                  setSelectedTaskId(run.tasks[0]?.id ?? null);
                  setExpanded(new Set([run.tasks[0]?.id].filter(Boolean) as string[]));
                }}
                style={{ textAlign: "left", width: "100%" }}
              >
                <div className="node-title">{run.repoPath}</div>
                <div className="muted" style={{ marginTop: 6 }}>
                  {run.status} · {run.id}
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <h2>任务树</h2>
            <p className="muted">默认展开正在运行和阻塞路径，点击节点查看详情。</p>
          </div>
          <div className="panel-body">
            {selectedRun ? (
              <TreeView
                tasks={selectedRun.tasks}
                selectedId={selectedTaskId}
                onSelect={setSelectedTaskId}
                expanded={expanded}
                onToggle={(id) => {
                  setExpanded((current) => {
                    const next = new Set(current);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    return next;
                  });
                }}
              />
            ) : (
              <div className="muted">先创建一个运行，任务树会在这里展开。</div>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-header">
            <h2>节点详情</h2>
          </div>
          <div className="panel-body details">
            <div className="detail-box">
              <div className="muted">选中节点</div>
              <pre>{selectedTask ? `${selectedTask.title}\n${selectedTask.status}` : "未选择任务"}</pre>
            </div>
            <div className="detail-box">
              <div className="muted">PRD / 验收标准</div>
              <pre>{selectedTask ? `${selectedTask.prd}\n\nAC:\n${selectedTask.acceptanceCriteria}` : "暂无内容"}</pre>
            </div>
            <div className="detail-box">
              <div className="muted">最近 20 条事件</div>
              <div className="log-stream">
                {recentEvents.map((event) => (
                  <div key={event.id} className="log-line">
                    <div className="log-meta">
                      <strong>{event.kind}</strong>
                      <span>{event.createdAt}</span>
                      {event.taskId ? <span>{event.taskId}</span> : <span>run</span>}
                    </div>
                    <div className="log-message">{event.message}</div>
                    {renderEventPayload(event.payload)}
                  </div>
                ))}
              </div>
            </div>

            <div className="detail-box full-log-box">
              <div className="muted">完整运行日志</div>
              <div className="log-stream full-log-stream">
                {fullEvents.length === 0 ? (
                  <div className="log-line">暂无日志</div>
                ) : (
                  fullEvents.map((event) => (
                    <div key={event.id} className="log-line">
                      <div className="log-meta">
                        <strong>{event.kind}</strong>
                        <span>{event.createdAt}</span>
                        {event.taskId ? <span>{event.taskId}</span> : <span>run</span>}
                      </div>
                      <div className="log-message">{event.message}</div>
                      {renderEventPayload(event.payload)}
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
