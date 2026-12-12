# 发布工作流

本文记录本仓库的标准发布路径。发布只有在用户明确要求时才执行；提交验证、hook 与门禁选择以 [项目档案 §7](PROJECT_GUIDE.md#7-常用命令与提交门禁从仓库根执行) 为准，本页不复制门禁清单。

## 工单维护切换

升级先应用迁移 `20261212000300_work_order_settings`。所有实例应保持原环境变量一致。首次读取时，只有原 `QMS_FULFILLMENT_WORK_ORDER_WRITE_ENABLED=true` 会初始化为履约接管，其余默认关闭。此后统一以数据库为准，修改环境变量不再切换维护方。

待全部实例升级完毕，备份数据库、确认履约系统就绪并暂停工单写入。管理员进入「系统管理 → 业务功能开关」，打开「履约系统接管工单」并确认。刷新工单页面，核对履约维护提示后恢复写入。回切前先停履约写入，关闭同一开关并核对 QMS 权限。无需重启。回滚到旧程序前，须先将旧版环境变量对齐当前维护方。

## 核心结论

功能代码合并到 `main` 后，不会直接发布生产。

真实链路是：

```text
功能分支
  -> 功能 PR
  -> 合并到 main
  -> release-please 自动创建或更新发布 PR
  -> 合并发布 PR
  -> 自动创建 qgs-v* tag
  -> deploy workflow 自动部署生产
  -> deploy 成功后才算发布完成
```

也就是说，发布分两次合并：

1. 合并功能 PR：把需求代码进 `main`。
2. 合并 release PR：生成版本、tag，并触发生产部署。

## Telegram webhook 配置

启用 Telegram 入站回调时，必须通过部署环境注入非空 `TELEGRAM_WEBHOOK_SECRET`，并把相同值配置为 Telegram `setWebhook` 的 `secret_token`；密钥不要写进仓库、请求示例或日志。标准回调请求头为 `x-telegram-bot-api-secret-token`。已有代理使用的非空 `x-tg-secret` 优先；该请求头为空或不存在时才回退到标准头，不能用正确的标准头覆盖错误的非空代理头。

回调地址为公开可达的 HTTPS `/api/telegram/webhook`，代理必须保留上述请求头和 JSON body。`TELEGRAM_API_BASE` 仅控制出站 Telegram API 地址，不替代 webhook 鉴权。未启用 Telegram 时可以保留空配置，此时 webhook 返回 503，不影响其他业务；已配置密钥但请求头缺失、不匹配时返回 401。处理器在读取 body 和调用回调服务前验证密钥，使用等长 UTF-8 字节的 `timingSafeEqual` 比较。

鉴权通过后，非 JSON 或回调字段类型错误返回 400，不调用回调服务。合法无回调更新及已接受的回调保留 `{ ok: true }` 的协议应答；回调业务继续异步执行，失败写入既有错误日志。部署后分别检查缺头拒绝、正确标准头放行和实际回调；本地验收使用独占数据库与本地 Telegram API 替身，不向真实群组发送消息。

授权范围统一见项目档案 §0。用户请求完整发布时，按已授权链路推进，无需逐步重复确认；只请求实现或修复时，按 §7 完成本地验证和独立提交，推送、建 PR、合并与发布须有对应授权。

## 新需求标准流程

1. 从最新 `main` 开功能分支。

   ```bash
   git switch main
   git pull --ff-only
   git switch -c codex/<scope>
   ```

2. 在功能分支完成需求、测试和文档更新。

3. 提交信息必须使用 release-please 能识别的 Conventional Commit，主题用中文描述实际改动，type 与 scope 保持英文：

   ```text
   feat(@qgs/web-antd): 新增项目履约菜单入口
   fix(@qgs/backend): 修正外协报检的责任部门校验
   docs(project): 更新日常开发指引
   chore(project): 清理无用脚本
   ```

   常用规则：
   - 新功能用 `feat(...)`，会触发 minor 版本。
   - 缺陷修复用 `fix(...)`，会触发 patch 版本。
   - 只改文档、测试或清理代码，通常不会单独触发新版本，除非已有待发布变更。
   - 独立代码改动分别形成本地提交，BUG 修复走独立 PR；提交验证、分支与授权约束见 [项目档案 §7](PROJECT_GUIDE.md#7-常用命令与提交门禁从仓库根执行)，本页不复制门禁。
   - scope 必须是当前工作区包名或 `project` 等既有通用 scope；Commitlint 报错时按提示改正，不扩大白名单。

4. 推送分支并创建功能 PR 到 `main`。

   ```bash
   git push -u origin codex/<scope>
   gh pr create --base main --head codex/<scope>
   ```

5. 等功能 PR 的 CI 全部通过后，再合并功能 PR。

   ```bash
   gh pr checks <功能PR编号> --watch
   gh pr merge <功能PR编号> --merge --delete-branch
   ```

6. 功能 PR 合并到 `main` 后，`release-please` workflow 会自动运行。

   它会创建或更新一个标题类似下面的发布 PR：

   ```text
   chore(main): release qgs x.y.z
   ```

7. 检查发布 PR 内容和 CI。

   发布 PR 通常只改这些文件：

   ```text
   .release-please-manifest.json
   CHANGELOG.md
   package.json
   ```

   必须等发布 PR 的检查全部通过：

   ```bash
   gh pr checks <发布PR编号> --watch
   ```

8. 合并发布 PR。

   ```bash
   gh pr merge <发布PR编号> --merge --delete-branch
   ```

9. 合并发布 PR 后，release-please 会创建 `qgs-v*` tag。

   这个 tag 会触发 `.github/workflows/deploy.yml`：

   ```text
   qgs-v0.14.0 -> deploy workflow -> build images -> push images -> deploy ECS
   ```

10. 等 deploy workflow 完成。

    ```bash
    gh run list --limit 10
    gh run watch <deploy-run-id>
    ```

    只有 deploy run 结论为 `success`，才算真正发布完成。

## 判断是否已经发布

不能只看 PR 是否合并。必须同时满足：

- 发布 PR 已合并。
- GitHub Release 已生成，对应 tag 形如 `qgs-v*`。
- `deploy` workflow 已完成且结论为 `success`。
- 本地 `main` 可 fast-forward 到远端最新提交，工作树干净。

推荐核对命令：

```bash
gh release list --limit 5
gh run list --limit 10
git status --short --branch
```

## 当前自动化配置

### release-please

配置文件：

- `.github/workflows/release-please.yml`
- `release-please-config.json`
- `.release-please-manifest.json`

触发条件：

```yaml
on:
  push:
    branches:
      - main
```

作用：

- 读取 `main` 上的 conventional commits。
- 自动维护版本号。
- 自动更新 `CHANGELOG.md`、`package.json`、`.release-please-manifest.json`。
- 自动创建或更新发布 PR。

### deploy

配置文件：

- `.github/workflows/deploy.yml`

触发条件：

```yaml
on:
  push:
    tags:
      - 'qgs-v*'
```

作用：

- 构建 backend Docker image。
- 构建 frontend Docker image。
- 推送镜像到 ACR。
- SSH 到 ECS 更新 compose 镜像 tag。
- 在旧 backend 保持在线时执行 Prisma migration 和本版本启动前置的 release maintenance。
- 仅在上述前置阶段成功后通过一次 Compose 启动命令切换新 backend/frontend 并执行健康检查。

### 发布前置数据任务

发布执行器的顺序是：preflight -> 拉取镜像 -> 启动 Redis -> Prisma migration -> release maintenance -> 启动新服务 -> healthcheck。migration 与 maintenance 运行期间旧 backend 保持在线；maintenance 成功后，执行器不再显式停止 backend，而是由一次 Compose 启动命令按新镜像重建 backend/frontend。单实例 Compose 重建仍会产生短暂连接中断，不属于零停机发布。maintenance 不是发布后的后台清理；它只能包含新版本启动前必须完成的幂等数据任务。

任务定义位于 `apps/backend/scripts/release-maintenance-manifest.ts`，由 `apps/backend/scripts/run-release-maintenance.ts` 读取并写入 `release_maintenance_tasks` ledger：

- 只连续执行 manifest 中声明、且 ledger 尚未 `COMPLETED` 的任务；历史任务不会被每次发布重放。
- 每项任务以 `taskKey + revision` 定位，并保存 SHA-256 checksum。完成且 checksum 一致时跳过；失败或 `RUNNING` 租约过期时在下一次发布重试。
- 同一 `taskKey + revision` 的 checksum 漂移会阻断发布。修复必须新增 revision，不能修改已完成记录。
- 历史 remediation、historical identity sidecar、投影重建、窗口/评分对账均为独立运维任务，禁止加入同步发布 manifest。

新增 release maintenance 前，必须确认它是该版本的启动前置条件、实现幂等，并提供稳定 taskKey、递增 revision、SHA-256 checksum 和测试。否则应改为独立运维命令或持久队列 worker。

### 有界执行与回滚

远端发布统一由 `scripts/deploy/run-remote-release.sh` 执行。它使用固定容器名 `qms-release-migration` 与 `qms-release-maintenance`，对镜像拉取、migration、maintenance 和健康检查设置上限；失败或超时后清理固定容器并恢复备份 compose 配置。若 migration 或 maintenance 失败，旧 backend 没有被 Compose 切换，回滚不会对 backend 执行启动操作；一旦 Compose 切换已开始，即使启动命令超时或失败，也会以旧 compose 配置再次启动 backend。preflight 会在切换前拒绝已有的固定 one-off 容器，避免误杀其他发布。

如果生产发布失败，重试前必须人工确认失败原因、检查 compose 回滚和数据库状态，并定向清理已确认属于该失败发布的旧随机名 one-off 容器。不得直接重跑发布，更不得使用宽泛 Docker prune 或跳过 maintenance。

## 常见误区

### 误区 1：功能 PR 合并后就是发布完成

不是。功能 PR 合并后只是进入 `main`，还需要 release-please 生成发布 PR，并合并发布 PR 触发 tag 和 deploy。

### 误区 2：release PR 合并后就是发布完成

也不是。release PR 合并后会生成 tag 并触发 deploy。必须等 deploy workflow 成功。

### 误区 3：看到 GitHub Release 就说明生产已经更新

不一定。GitHub Release 只说明 tag/release 已生成。生产是否更新，以 `deploy` workflow 是否成功为准。

### 误区 4：所有 commit 都会触发新版本

不是。release-please 主要根据 Conventional Commit 判断是否需要发版。`feat` 和 `fix` 会进入版本变更；普通 `docs`、`chore` 不一定触发新版本。

## 发布失败时的处理原则

- 发布 PR CI 失败：先修代码或测试，再等 release-please 更新发布 PR；不要强合。
- deploy 失败：查看失败 step 日志，优先确认镜像构建、ACR 登录、ECS SSH、Prisma migration、健康检查。
- maintenance 失败、租约未过期或 checksum 漂移：保持 fail-closed。先确认 ledger 状态、任务版本与 checksum；失败/过期租约可由后续发布重新领取，漂移必须新增 revision。不要删除 ledger 记录规避门禁。
- 发现旧随机名 migration/maintenance 容器：先人工核对来源和日志，再定向删除确认残留；固定容器残留会被 preflight 拒绝，清理后才能重试。
- migration 失败：不要手动改生产表结构，必须通过 Prisma migration 或既有 deploy baseline 逻辑处理。
- deploy 成功前，不要对外宣称发布完成。

## 最小口令

只有用户明确要求“合并 PR 并发布”时，才按完整链路执行：

```text
检查功能/发布 PR
  -> 等 CI 全绿
  -> 合并 PR
  -> 等 release/tag
  -> 等 deploy workflow
  -> 确认 success
  -> 同步本地 main
```

用户只要求实现、修复或提交时，按项目档案 §7 完成本地验证和独立提交；不自动推送、合并、打 tag 或部署。链路中任一步失败都先处理该失败，不越过门禁。
