# AgentLoop Windows MVP

本地 Windows-only 的 PRD 拆解与执行调度台。

## 启动

```bash
pnpm install
pnpm dev
```

## 验证

```bash
pnpm typecheck
pnpm build
```

## 说明

- 首页是树形任务视图。
- 运行时会把状态、事件和数据库写到 `.agentloop/`。
- 当前版本使用 Node 24 内置 `node:sqlite`。
