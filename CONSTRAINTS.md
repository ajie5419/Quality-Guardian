# CONSTRAINTS.md — 硬约束

本文件维护技术红线；新增或修改代码不得引入违规。已确认的历史债务按下文基线管理，不因规则存在就视为当前任务的整改授权。

授权、工作区保护、按需验证及提交统一见 [项目档案](docs/PROJECT_GUIDE.md) §0/§7；本文件只维护技术红线，领域细则按该档案 §9 读取。

## 工具与秘密

1. 包管理只用 pnpm，禁止 npm/yarn。
2. 禁止硬编码或提交密钥、token、数据库连接串及秘密 `.env` 文件；运行配置通过环境变量注入。
3. 生产文件存储使用阿里云 OSS；缺失配置回退本地 `uploads/` 不构成持久化保障，不得据此宣称生产存储就绪。

## 路由层规范

1. `apps/backend/api/` 文件不超过 50 行，只做认证、授权、参数校验、调用 service 和响应转换；禁止直接 import Prisma 或编写业务逻辑。
2. 非公开业务端点必须认证。用户会话接口使用 `verifyAccessToken`；已有机器接口按所属领域契约使用专用客户端认证，不得因跳过 JWT 就跳过认证，也不得擅自扩大公开白名单。
3. 写入和导出入口按 [权限契约](docs/permission-module.md) 声明操作权限；登录态不能替代操作授权。
4. 用户输入使用 zod schema 校验；`readBody`、query、path 参数均不能靠 `as Record<string, unknown>` 或 `as any` 绕过校验。
5. JSON 业务响应使用 `utils/response.ts` 系列助手，业务错误通过 `businessErrorResponse` 转换；禁止自造响应形状。端点样板见 [API 规范](docs/api-conventions.md)。

## Service 层规范

1. `modules/` 单文件不超过 500 行，单个方法不超过 50 行；超限按职责拆分。
2. 禁止 `execSync`，外部命令异步执行。
3. 禁止全表加载到内存再分页；分页在数据库层完成，`pageSize` 最大 100，聚合使用 `groupBy`/`aggregate`。
4. 远程排序必须映射到数据库字段或已落库指标快照，在数据库层完成 `orderBy + skip + take`，禁止只排序当前页。
5. Excel/CSV 解析复用 `utils/excel-parser.ts`，不嵌入 service。
6. 供应商/外协画像的历史使用项目由后端从报检任务聚合；禁止前端拼接当前页列表或检验记录冒充完整历史。
7. 报检 `qms_inspection_requests.attachments` 只投影到 `inspections.selfCheckDocuments`；`closeAttachments` 只投影到 `inspections.documents`，禁止混用或在前端临时合并两个来源。

## 模块边界规范

1. 业务逻辑属于 `modules/`，`utils/` 仅容纳白名单基础设施；不得新增 `services/`、`core/module-registry/`、`core/master-data/` 目录。
2. 每个模块只操作自己拥有的表；归属由 `apps/backend/prisma/schema.prisma` 的 `// @module` 注释标注。
3. 跨模块只通过目标模块 `index.ts` 的公共 API 访问，允许 service、类型、schema 及必要公共常量/函数；禁止 import 内部文件、直接查对方表或暴露内部实现及 Prisma 实例。
4. 共享基础设施复用既有 `utils/`，共享业务能力提取为模块；禁止复制业务实现或把业务逻辑移进 `utils/`。
5. 审计、数据权限、ID 解析等横切能力复用框架入口，禁止业务 service 另建一套；必要的权限上下文传递和框架调用仍须完成。

## 新增模块规范

最小结构（目录位于 `apps/backend/modules/`）：

```text
new-module/
├── index.ts                    # Public API: services, schemas, types
├── new-module.service.ts       # Business logic
├── new-module.module.ts        # Menus, data scope, audit, ID resolution
└── new-module.service.test.ts  # Behavioral regression tests
```

1. 在 `apps/backend/utils/module-loader.ts` 的 `MODULE_DECLARATIONS` 注册声明；新增表标注 `// @module new-module`，对外业务入口在 `api/` 建对应路由。
2. 创建模块 `ARCHITECTURE.md`，说明职责、关键表、公共接口与特殊约束。
3. 新增 `apps/backend/modules/<x>/`、`apps/backend/api/<x>/`、`apps/backend/api/qms/<x>/`、`apps/web-antd/src/views/<x>/` 或 `apps/web-antd/src/views/qms/<x>/` 顶层目录，同次变更更新 [code_map.md](code_map.md)；职责变化按代码地图的维护规则处理。

## 类型安全规范

1. 非测试代码禁止 `as any`、非空断言 `!`、`as unknown as T`；用类型设计、收窄和显式守卫解决。允许 `as const`；测试 mock 可使用 `as any`。
2. 禁止 `(prisma.xxx as any)` 绕过 schema；表必须正式声明。
3. 后端非测试 TypeScript 必须通过类型感知 ESLint：禁止悬空 Promise、把 Promise 当布尔值或 void 回调、对非 Promise 使用 `await`、抛出非 `Error`、遗漏联合类型/枚举的 `switch` 分支，以及未标注为 `unknown` 的 Promise catch 参数。

## 字段与数据规范

1. 数据库结构必须通过 Prisma migration 演进，禁止手改表、手写或原地篡改 migration SQL；migration 不得夹带业务数据操作。生成与部署流程见 [数据库契约](docs/database.md)。
2. 软删除表的正常业务查询必须过滤 `isDeleted: false`；恢复、审计、同步删除标记等已有领域契约明确要求读取已删除行时，按该契约处理，不把例外扩散到普通读路径。
3. 主键使用 cuid（Prisma `@default(cuid())` 或 `@paralleldrive/cuid2`），禁止 `Date.now()` 生成 ID。
4. 原始 SQL 必须参数化，优先使用 Prisma tagged template；禁止拼接用户输入，禁止 `$queryRawUnsafe` 与模板字符串组合。
5. 禁止硬编码工序名、供应商名、字典项等业务值；业务分支使用共享枚举常量，不用展示名称或中文字符串字面量判定。
6. 数据库字段以 schema 为来源，请求/响应通过共享 DTO 表达，禁止多处重复定义字段/列名。新增主数据类型须提供管理接口（CRUD），引用存 canonical ID，不能只存 name。

## 数据契约规范

权威领域细则见 [数据契约](docs/data-contract.md)。

1. 跨两张以上业务表复用、用于查询/统计/报表维度、来自主数据/字典/派生的 name 字段，必须登记 `apps/backend/utils/master-data-fields.ts`（source、canonical、targets、读写策略）。写路径接 `governed-write` 的 `buildGovernedXxxWriteFields` 或等价守卫。
2. 统计/报表按 canonical ID 聚合，禁止按名称归并；主数据引用保留 name 快照与对应 canonical ID（如 `supplierName` + `supplierId`）。已有同概念治理键必须复用，历史别名在登记中显式映射，禁止新增第三套字段名。
3. 请求/响应字段用 camelCase；布尔字段用 `is`/`has` 前缀，时间字段用 `At` 后缀或数据契约及字段门禁已认可的语义时间命名，不为统一后缀擅改既有契约。
4. 改动受控字段前核对影响面：schema → 治理登记 → governed-write → service/统计 → shared DTO → 前端 → code_map → 历史回填；按实际影响更新，不把清单视为生产回填授权。
5. 共享类型、枚举、错误码从 `@qgs/shared` 导入，禁止在 `views/` 重复定义。表单字段与后端 DTO 一致，禁止自造字段名、按名称猜 ID 或拼接已分页结果再过滤。
6. Web 请求走 `useRequest` 系列，小程序走 `api/request.ts`；禁止业务页面裸用 `axios`/`fetch`，禁止硬编码部门/供应商 ID、工序名或字典 key。

## 错误处理与并发安全

1. 业务失败抛 `BusinessError(code, message, httpStatus)`，`code` 必须来自 `@qgs/shared` 的 `ErrorCode` 字典；新增错误码先登记，禁止自由字符串和 `new Error('VALIDATION:...')` 等旧式前缀错误。
2. 保持标准响应顶层 `code: 0/-1`；`businessErrorResponse` 将业务错误码放入 `error.code`。前端按字典分级处理 VALIDATION、FORBIDDEN/UNAUTHORIZED、CONFLICT 等错误，不把业务码改写到顶层状态码。
3. 禁止空 catch 或吞掉错误。路由调用 `logApiError`，模块使用 `createModuleLogger` 并记录原始错误和上下文（`error`/`fatal`）；正常可恢复分支可按既有模式用 `logApiWarn`，不能只为通过检查降低错误级别。禁止 `console.log/warn/error`。B-E2 检查器接受的名字不等于对应函数已存在或错误已被正确处理。
4. 状态检查与依赖它的写入必须在同一事务内完成，或使用含预期状态/版本的条件写入并检查受影响行数。仅把普通读写包进 `$transaction` 不保证并发互斥；按场景使用 CAS、锁或明确的隔离策略，冲突时拒绝覆盖。
5. 私有数据写入必须同时满足操作授权与对象范围/所有权约束，复用所属模块的 scoped repository 或显式所有权守卫。`4.data-scope.ts` 只解析并注入上下文；命中前缀不代表查询或写入已应用范围条件，版本条件也不能替代范围条件。细则见 [权限契约](docs/permission-module.md)。

## 发布与维护

1. 发布连续执行 migration 和本版本 manifest 声明、release ledger 尚未完成的启动前置幂等任务；依赖快照/物化指标的功能不能要求人工进生产容器补脚本。
2. 维护任务使用稳定 `taskKey`、递增 `revision` 和 SHA-256 checksum；已完成 revision 不得原地修改，checksum 漂移必须阻断发布。
3. 历史 remediation、sidecar 初始化/重建、投影重建、窗口/评分对账走独立、可审计的运维流程，禁止加入同步 release maintenance。
4. 发布必需的 backfill/maintenance 入口必须随 Docker image 发布并由 deploy workflow 调用，不能只留在仓库源码。流程见 [发布契约](docs/release-workflow.md)。

## 测试位置与隔离

1. 新增业务逻辑须有行为单元测试；验证条件分支、计算、状态流转或错误边界，不用无断言、mock 回声或仅复制实现的测试充数。细则见 [测试标准](docs/testing.md)。
2. 后端测试与被测源码同目录，禁止集中 `__tests__/`、`tests/`、`test/`（B-TEST1）。`foo.<suffix>.test.ts` 对应同目录 `foo.<suffix>.ts`（B-TEST2）；已有合法聚合测试按既有基线管理，不新增孤儿测试或以扩大基线绕过规则。
3. 测试 import `~/utils/prisma` 时，同文件必须 `vi.mock('~/utils/prisma', …)`（B-TEST3）。单元测试不连真实数据库；集成/E2E 只连明确隔离的测试环境，禁止使用共享开发库或生产库。
4. 测试必须有有效断言，不得禁用测试；禁止重复 hook、无效 describe 回调、无效 expect，以及为恢复门禁删除有效用例、放宽业务预期或掩盖失败。

## 架构守护与历史债务

1. 检查入口为 `scripts/check-qms-architecture.sh`，AST 规则在 `scripts/check-qms-source-rules.mjs` 等子检查实现；禁止用注释、换行或语法变体绕过。自动检查通过不证明语义正确或所有红线均已覆盖。
2. changed 与 all 模式的范围、基准和基线处理不能相互替代；B-MAP1 仅在 changed 模式检查。提交门禁、hook、CI 的实际执行链以项目档案 §7 和对应配置为准。
3. `scripts/qms-architecture-baseline.txt` 仅冻结已确认的历史债务，不是永久豁免。AST 条目使用 `rule|path|stable-fingerprint|count`，行数条目使用 `rule|path|max-lines`。
4. 债务数量与文件行数允许下降；新增指纹、数量增长或超过基线行数上限必须阻断。修复时删除或收紧对应 baseline，禁止扩大基线规避门禁。

## 微信小程序约束（`apps/weapp/`）

领域开发细则见 [小程序开发文档](docs/weapp-development.md)，同时适用上文类型、数据与错误规范。

1. 业务接口走鉴权路径，不直接调用 `/api/qms/public/`；API 地址通过 `VITE_API_BASE_URL` 注入，不硬编码。需鉴权请求走 `api/request.ts`，上传使用自动附带 Authorization 的 `uploadFile()`。
2. 不存用户密码，不绕过微信登录流程；切换账号先 `/api/auth/wx-unbind` 再清 token，token 刷新失败清除所有本地存储并跳转登录页。
3. 禁止提交 `WX_APPID`、`WX_APP_SECRET`、`WX_SESSION_SECRET` 等部署配置和秘密；所需变量在领域文档维护，不在此复制环境清单。
4. 角色从 `userInfo.roles` 判断，禁止硬编码 userId。派工员判断包含 `super`/`admin`/`dispatch`/`manager`/`schedule`；按角色区分派单入口与检验录入入口。
5. 页面使用 `useUserStore` 管理 token，禁止直接 `uni.getStorageSync('accessToken')`。响应式布局用 rpx，样式复用 `uni.scss` 变量。
6. weapp 的 vue-tsc 因 uni-app-types 全局冲突保留现有 skip，ESLint/Prettier 仍须通过；skip 不能称为类型验证通过。
7. 微信 code 的 mock openid 只允许开发环境分支，必须由 `NODE_ENV` 严格守护；生产禁止启用 mock。
8. Vite 环境变量在启动时读取；配置修改不代表运行态已生效。是否重启按项目档案 §0 的有效授权执行，未验证时明确记录。
