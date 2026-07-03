import type { TaskRecord, TreeTask } from "@/lib/types";

export function buildTaskTree(tasks: TaskRecord[]) {
  const map = new Map<string, TreeTask>();
  const roots: TreeTask[] = [];

  for (const task of tasks) {
    map.set(task.id, { ...task, children: [] });
  }

  for (const task of tasks) {
    const node = map.get(task.id)!;
    if (task.parentId) {
      const parent = map.get(task.parentId);
      if (parent) {
        parent.children.push(node);
      } else {
        roots.push(node);
      }
    } else {
      roots.push(node);
    }
  }

  const sort = (items: TreeTask[]) => {
    items.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
    for (const item of items) sort(item.children);
  };

  sort(roots);
  return roots;
}
