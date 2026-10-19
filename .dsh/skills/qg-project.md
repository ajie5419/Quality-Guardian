---
name: qg-project
description: Quality Guardian 项目规则入口；在该仓库开发、调查、审查或维护规则时，按任务范围定位项目档案与领域文档。不用于与项目无关的问答。
whenToUse: 在 Quality Guardian 仓库及其独立 worktree 中处理项目任务时加载。
---

# Quality Guardian 项目入口

本文件只是 .dsh 客户端的技能路由，不改变注册方式；未提供技能加载能力时直接读取仓库根 AGENTS.md。路径以当前 worktree 根解析。

1. 先读 docs/PROJECT_GUIDE.md 第 0 节，确定只读、实现或专项治理；状态与待办分别读 PROJECT_STATE.md、PROGRESS.md。
2. 改代码前读 CONSTRAINTS.md，用 code_map.md 定位模块并读其 ARCHITECTURE.md；其余领域文档按项目档案第 9 节选取。
3. 验证与提交按第 7 节，模型分工按第 8 节，完成记录按第 10 节；只读任务不改代码、日志、状态或外部系统。
4. 只有用户明确授权专项治理时才执行 docs/governance-charter.md；发现同类问题不自动扩大范围。

用户明确请求优先于本技能；规则阻塞时说明来源与缺少的条件。
