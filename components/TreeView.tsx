"use client";

import type { TreeTask } from "@/lib/types";

const statusTone: Record<string, string> = {
  created: "accent",
  decomposing: "warn",
  waiting_children: "warn",
  ready_to_execute: "accent",
  executing: "warn",
  reviewing: "accent",
  approved: "good",
  rejected: "bad",
  merging: "warn",
  merged: "good",
  cleaned: "good",
  done: "good",
  blocked: "bad",
};

type Props = {
  tasks: TreeTask[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  expanded: Set<string>;
  onToggle: (id: string) => void;
};

function Node({
  task,
  depth,
  selectedId,
  onSelect,
  expanded,
  onToggle,
}: {
  task: TreeTask;
  depth: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  expanded: Set<string>;
  onToggle: (id: string) => void;
}) {
  const isOpen = expanded.has(task.id) || task.status === "executing" || task.status === "blocked";
  const tone = statusTone[task.status] ?? "accent";
  const hasChildren = task.children.length > 0;

  return (
    <div className="tree-node" style={{ marginLeft: depth === 0 ? 0 : 0 }}>
      <div className={`node-card ${selectedId === task.id ? "selected" : ""}`} onClick={() => onSelect(task.id)}>
        <div className="node-head">
          <div style={{ minWidth: 0 }}>
            <div className="node-title">{task.title}</div>
            <div className="muted" style={{ marginTop: 6 }}>
              深度 {task.depth} · 重试 {task.retryCount} · {task.agentRole ?? "unknown"}
            </div>
          </div>
          {hasChildren ? (
            <button
              type="button"
              className="btn secondary"
              onClick={(event) => {
                event.stopPropagation();
                onToggle(task.id);
              }}
            >
              {isOpen ? "收起" : "展开"}
            </button>
          ) : null}
        </div>
        <div className="badge-row">
          <span className={`badge ${tone}`}>{task.status}</span>
          {task.branchName ? <span className="badge">branch: {task.branchName}</span> : null}
          {task.worktreePath ? <span className="badge">worktree: {task.worktreePath}</span> : null}
        </div>
      </div>
      {hasChildren && isOpen ? (
        <div className="node-children">
          {task.children.map((child) => (
            <Node
              key={child.id}
              task={child}
              depth={depth + 1}
              selectedId={selectedId}
              onSelect={onSelect}
              expanded={expanded}
              onToggle={onToggle}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function TreeView({ tasks, selectedId, onSelect, expanded, onToggle }: Props) {
  return (
    <div className="tree">
      {tasks.map((task) => (
        <Node
          key={task.id}
          task={task}
          depth={0}
          selectedId={selectedId}
          onSelect={onSelect}
          expanded={expanded}
          onToggle={onToggle}
        />
      ))}
    </div>
  );
}
