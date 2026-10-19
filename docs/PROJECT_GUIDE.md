---
name: project-guide
description: Quality Guardian 的任务范围、按需验证和提交规则。
---

# Quality Guardian 项目档案

QMS 三端：`apps/backend`、`apps/web-antd`、`apps/weapp`，共享契约在 `packages/qgs-shared`。版本以 package.json、workspace catalog 和 lockfile 为准。

## 0. 任务范围与执行边界

- 只做用户当前任务。解释、调查、审查保持只读；实现、修复、优化直接完成范围内修改、必要本地验证和独立提交，无需反复确认。
- 实现授权包含本地临时服务、隔离测试资源和本任务独占进程的启动、重启、清理。共享服务、生产写入、推送、建 PR、合并和发布须有对应授权；已有授权跨轮有效。
- 修改前核对目标文件已有差异，保留用户和其他 Agent 的内容；只暂存本任务，不全量暂存、自动 stash、笼统回滚或顺手清理。重叠无法区分时只暂停受影响部分。
- 默认局部修改、单 Agent 执行，不为小任务建计划文档或套治理流程；提交使用 `codex/` 分支，不直接提交到受保护分支。
- 用户当前要求优先于历史约定。工具、模型与技能用实际可用能力，不为切换配置停工；不读取或输出秘密，不擅自扩大操作权限。

## 7. 常用命令与提交门禁（从仓库根执行）

- **修改哪些，验证哪些。** 文档检查改动文件的格式、链接和一致性；代码检查受影响的文件、消费者与行为，并运行改变的路径。界面变动验证相关页面，E2E 只选相关 scope。
- 类型、架构、迁移、指标和 docs-drift 按实际影响选择；不要求固定检查清单，不自动全量，不因无关存量问题扩展任务。完整验证仅在用户明确要求时执行。
- 直接运行所需的现有命令；不维护本地检查调度器、缓存或 pre-push 重复门禁。pre-commit 只格式化/lint 暂存文件并重新暂存修复结果，commit-msg 校验标题；CI 保持现有配置。
- 有效结果可复用，只有相关内容或环境改变、失败或证据不足时再跑。相关失败修复复验；环境或存量问题阻塞时说明路径与缺口，继续其他可执行部分。不放宽业务预期、删有效测试或扩大 baseline 来取得通过。
- 每项独立代码变更验证后单独本地提交，包含必要测试和文档。标题使用 Conventional Commit 类型与中文描述，如 `fix: 修复报检重复提交`；代码和注释用英文，对话与文档用中文。
- BUG 修复独立 PR、单独审查，不混入功能或无关重构。创建/推送 PR 按有效授权执行，本地完成不代表已合并或部署。
- 交付只报告改动、实际验证、提交与未完成的验收；不把静态通过、旧结果或本地提交说成运行验收或生产生效。

## 9. 文档地图（按需读取）

| 场景 | 读取 |
| --- | --- |
| 实现或审查代码 | [技术红线](../CONSTRAINTS.md)、[代码地图](../code_map.md)、相关模块 ARCHITECTURE.md |
| 当前状态 / 待办 | [PROJECT_STATE.md](../PROJECT_STATE.md) / [PROGRESS.md](../PROGRESS.md) |
| API / 测试 | [API 规范](api-conventions.md) / [测试标准](testing.md) |
| 字段、DTO、错误码 / 权限与并发 | [数据契约](data-contract.md) / [权限契约](permission-module.md) |
| 数据库 / 发布 | [数据库契约](database.md) / [发布流程](release-workflow.md) |
| 日常开发 / 微信小程序 | [开发指引](development-workflow.md) / [小程序开发](weapp-development.md) |
| 售后、质量损失、报表 | [三模块契约](after-sales-quality-loss.md) |
| 业务指标 / 技术聚合 / canonical 身份 | [指标定义](metrics/metric-registry.md) / [聚合登记](metrics-registry.md) / [身份治理](master-data-identity-governance.md) |
| 用户已指定的专项治理 | [治理方法](governance-charter.md)，不用于普通实现 |

## 10. 维护与记录

通用流程只在本文件维护，技术红线在 CONSTRAINTS.md，领域细则在对应契约。AGENTS.md、CLAUDE.md、项目技能只做路由，WATCHDOG.md 只补充顾问重点；文件存在不代表客户端已加载。

用户可见行为、公共契约或执行规则改变时更新 CHANGELOG；进度、地图和待办实际变化时才更新对应记录。硬数据由 docs:sync 生成，保留人工内容；不为每次任务机械同步历史。
