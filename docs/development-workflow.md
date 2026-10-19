# 日常开发指引

本页提供开发样板和故障定位；验证与提交要求以 [项目档案 §7](PROJECT_GUIDE.md#7-常用命令与提交门禁从仓库根执行) 为准，本页不另设门禁。

## 验证本次改动

按项目档案 §7 选择相关文件、测试和实际运行路径，直接使用已有检查命令。不自动生成检查计划，不扫描其他任务的未提交内容，不在 push 时重复验证。

只在状态、地图或模块统计确有变化时运行 `pnpm run check:docs-drift`。若数字漂移，使用 `pnpm run docs:sync` 更新硬数据并审阅差异；地图与人工业务说明按实际情况修改，不顺手同步无关内容。

## 提交 scope 报错如何修复

Commitlint 的错误消息直接展示当前工作区实际包名和原有通用 scope。以当次消息列出的清单为准；包改名或移除后，提示随工作区变化，不把固定的应用名当作永远合法。错误提示中的示例是英文，本地提交主题按项目约定用中文描述改动：

```bash
rtk git commit -m "chore(project): 更新日常开发指引"
```

`project` 是已有的通用 scope；省略 scope 仍按原规则允许。不要为了使用 `tooling` 等未登记 scope 增加白名单或关闭 Commitlint。类型、空主题和标题长度检查仍然阻断违规提交。独立代码改动分别本地提交，BUG 修复走独立 PR；提交与推送授权见项目档案 §7 和第 0 节。

## 看懂门禁失败

```bash
pnpm run check:qms-arch -- --explain B-R1
```

失败输出先给 `[规则] 文件:行号 原始违规原因`，汇总后按失败规则给出中文原因、修复方法、范例和参考文档。原有历史基线仍只容纳已登记债务，不允许新增同类债务或超过原上限。修复代码后用原来的 `--changed` 或 `--all` 范围重跑；不要提高 baseline、补 allow marker 或关闭门禁来消除提示。

例如 B-R1 要把 Prisma 查询移到 Service，不是改 import 拼写；R-SCOPE 要沿用对象范围，认证成功或知道 ID 都不足以授权；R-SM 要把原状态放进事务内 CAS 条件并检查更新数量。子脚本运行异常与业务违规分别保留失败状态，不能当成零违规。

## 报检 → 检验完成 → 关联不合格项

参照 [检验模块契约](../apps/backend/modules/inspection/ARCHITECTURE.md)。这里的“关单”实际是一次检验完成操作：PASS 才进入 CLOSED；FAIL 创建/关联不合格项并保持 INSPECTING，等待处理或复检，不能把 FAIL 写成 CLOSED。

| 环节 | 当前入口与实现 | 新代码应复用的边界 |
| --- | --- | --- |
| 报检 | `apps/backend/api/qms/inspection/requests/v2.post.ts` → `inspection-request-create.post.service.ts` | CREATE 权限、V2 schema、canonical ID、登录创建幂等；V1 不再创建 |
| 完成检验 | `apps/backend/api/qms/inspection/requests/[id]/close.post.ts` → `inspection-request-close.post.service.ts` → `inspection-request-close.service.ts` | CLOSE 权限、输入校验、对象权限、DataScope、原状态 CAS |
| 生成/关联 NC | `inspection-request-close-issue.service.ts`、`inspection-request-close-linked-issue.service.ts` | 复用统一 issue 创建能力并传外层 tx；身份继承，NC 编号服务端分配 |
| 提交后副作用 | `inspection-request-close-effects.service.ts` | 附件快照 CAS 与有限重试；单项失败隔离，不回滚已经完成的主事务 |

表内未展开的文件均在 `apps/backend/modules/inspection/`。权限、事务、身份、幂等已经有实现，应使用这些入口扩展，避免再写一套简化的关闭业务。

### API 最小样板

GET 的认证、Zod、错误响应样板见 [API 规范](api-conventions.md)。现有 CLOSE 写端点（`apps/backend/api/qms/inspection/requests/[id]/close.post.ts`）如下；放到新域时替换成该域已经登记的权限和服务，不把 inspection 的权限当通用权限：

```typescript
import { INSPECTION_REQUEST_PERMISSION_CODES } from '@qgs/shared';
import { defineEventHandler } from 'h3';
import upstreamHandler from '~/modules/inspection/inspection-request-close.post.service';
import { authorizeWrite } from '~/modules/rbac';
import { logApiError } from '~/utils/api-logger';
import { businessErrorResponse, isBusinessError } from '~/utils/business-error';
import { internalServerErrorResponse } from '~/utils/response';

export default defineEventHandler(async (event) => {
  try {
    await authorizeWrite(event, INSPECTION_REQUEST_PERMISSION_CODES.CLOSE);
    return await upstreamHandler(event);
  } catch (error) {
    logApiError('inspection-request-close-auth', error, undefined, event);
    if (isBusinessError(error)) return businessErrorResponse(event, error);
    return internalServerErrorResponse(event, '关闭报检单失败');
  }
});
```

这一层仅适用于已有 upstream handler 的模块内路由适配；认证、Zod、对象范围、统一响应和错误日志仍由已核对的 handler/Service 完成，不能复制空 handler 后宣称安全。跨模块调用只能从目标 `index.ts` 导入公开能力；新增模块必须声明、注册并同步地图。

### Service 最小样板

先从已有 `inspection-request-responsibility-options.service.ts` 的公开方法开始：类型来自共享包，调用其他模块的公开服务，不直接查询其表。下面是该文件的真实实现：

```typescript
import type {
  InspectionIssueResponsibilityType,
  InspectionRequestResponsibilityOptions,
} from '@qgs/shared';

import { getInspectionRequestResponsibilitySupplierCategory } from '@qgs/shared';
import { DeptService } from '~/modules/dept';
import { SupplierService } from '~/modules/supplier';

export const InspectionRequestResponsibilityOptionsService = {
  async list(options: {
    keyword?: string;
    responsibilityType: InspectionIssueResponsibilityType;
  }): Promise<InspectionRequestResponsibilityOptions> {
    const keyword = String(options.keyword || '').trim();
    const supplierCategory = getInspectionRequestResponsibilitySupplierCategory(
      options.responsibilityType,
    );
    const [departments, suppliers] = await Promise.all([
      options.responsibilityType === 'OUTSOURCING_UNIT'
        ? Promise.resolve([])
        : DeptService.listActiveOptions(keyword),
      supplierCategory
        ? SupplierService.listActiveOptions({
            category: supplierCategory,
            keyword,
          })
        : Promise.resolve([]),
    ]);
    return {
      departments,
      responsibilityType: options.responsibilityType,
      suppliers,
    };
  },
};
```

复杂写业务不要把这个只读样板当作关闭事务模板。关闭业务应沿用现有 `InspectionRequestCloseService.closeRequest`，特别保留以下结构：

```typescript
// Fragment inside the existing close transaction; not a standalone service.
const guard = await txRequestRepo.updateAccessible(
  {
    data: { status: INSPECTION_REQUEST_STATUS.INSPECTING },
    where: { id, isDeleted: false, status: request.status },
  },
  scopedAccess,
);
if (guard.count === 0)
  throw new BusinessError(ErrorCode.CONFLICT, '状态已变化，请刷新重试', 409);
// Create inspection records and linked issues with the same tx.
```

片段中的 `txRequestRepo` 来自当前事务的 `createScopedRepository`；`scopedAccess` 必须来自已有认证、数据权限与对象授权链路。片段不能独立复制上线：还需要合法状态检查、责任身份一致性、PASS/FAIL 分支、关联记录以及提交后副作用。不要默认构造 ALL 范围，也不要只做事务外“读取状态→写入”。

### 测试最小样板

文件与被测 Service 同目录。以下结构取自现有测试：调用真实公开服务，只 mock 模块边界，断言分支行为而不是复述 mock 的返回值：

```typescript
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeptService } from '~/modules/dept';
import { SupplierService } from '~/modules/supplier';

import { InspectionRequestResponsibilityOptionsService } from './inspection-request-responsibility-options.service';

vi.mock('~/modules/dept', () => ({
  DeptService: { listActiveOptions: vi.fn() },
}));
vi.mock('~/modules/supplier', () => ({
  SupplierService: { listActiveOptions: vi.fn() },
}));

describe('inspection request responsibility options', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(SupplierService.listActiveOptions).mockResolvedValue([]);
  });

  it('loads external options without reading internal departments', async () => {
    const result = await InspectionRequestResponsibilityOptionsService.list({
      responsibilityType: 'OUTSOURCING_UNIT',
    });

    expect(DeptService.listActiveOptions).not.toHaveBeenCalled();
    expect(result.departments).toEqual([]);
  });
});
```

断言重点在“哪条分支读了什么、没读什么、对外返回什么”。仅让 mock 返回某个值再断言结果等于该值（mock 回声），或把实现细节复制进断言，都不构成行为验证。其他真实公开服务的测试可参考同目录已有用例。

直接导入 `~/utils/prisma` 的测试必须在同文件 mock Prisma（CONSTRAINTS B-TEST3），断言与 mock 边界要点见 [测试标准](testing.md)。定向检查从仓库根执行：

```bash
rtk vitest run apps/backend/modules/inspection/inspection-request-responsibility-options.service.test.ts
```

新增关闭逻辑至少覆盖：非法输入拒绝、无权限不写入、CAS 失配回滚且无副作用、PASS 关闭、FAIL 保持未关闭并关联 NC、身份冲突拒绝、外层 tx 传播、提交后单项副作用失败隔离。现成参考：

- `apps/backend/modules/inspection/inspection-request-close.service.test.ts`
- `apps/backend/modules/inspection/inspection-request-close-responsibility.service.test.ts`
- `apps/backend/modules/inspection/inspection-request-close-effects.service.test.ts`
- `apps/backend/modules/inspection/inspection-request-create.service.test.ts`

这些样板没有创建新业务端点、迁移数据或代替真实角色的端到端验收。
