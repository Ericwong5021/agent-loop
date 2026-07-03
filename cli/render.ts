import type { AgentRunRecord, TreeTask } from "@/lib/types";

function buildNodeLine(task: TreeTask, agentRun: AgentRunRecord | null) {
  const parts = [
    task.title,
    `[${task.status}]`,
    `role=${task.agentRole ?? "unknown"}`,
    `retry=${task.retryCount}`,
  ];
  if (agentRun) {
    parts.push(`agent=${agentRun.role}:${agentRun.status}`);
  }
  return parts.join(" ");
}

function walkTree(
  tasks: TreeTask[],
  latestAgentRunsByTaskId: Record<string, AgentRunRecord>,
  prefix: string,
  lines: string[]
) {
  tasks.forEach((task, index) => {
    const isLast = index === tasks.length - 1;
    const connector = isLast ? "└─ " : "├─ ";
    const childPrefix = prefix + (isLast ? "   " : "│  ");
    lines.push(prefix + connector + buildNodeLine(task, latestAgentRunsByTaskId[task.id] ?? null));
    if (task.children.length > 0) {
      walkTree(task.children, latestAgentRunsByTaskId, childPrefix, lines);
    }
  });
}

export function renderTaskTree(tasks: TreeTask[], latestAgentRunsByTaskId: Record<string, AgentRunRecord>) {
  if (tasks.length === 0) {
    return "(no tasks)";
  }

  const lines: string[] = [];
  walkTree(tasks, latestAgentRunsByTaskId, "", lines);
  return lines.join("\n");
}
