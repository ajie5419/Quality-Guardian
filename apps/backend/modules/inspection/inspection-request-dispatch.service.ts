import type { EventHandlerRequest, H3Event } from 'h3';
import type { ResolvedDataScope } from '~/modules/data-scope';
import type { UserSession } from '~/utils/jwt-utils';

import type { AuthorizedSourceContext } from './inspection-request-close-effects.service';

import { Prisma } from '@prisma/client';
import { TASK_DISPATCH_STATUS } from '@qgs/shared';
import { z } from 'zod';
import { PartMasterService } from '~/modules/part-master';
import { RbacService } from '~/modules/rbac/rbac.service';
import { recordBusinessAuditLog } from '~/modules/system-log/audit-log';
import { UserService, WxSubscribeMessageService } from '~/modules/user';
import { BusinessError } from '~/utils/business-error';
import { buildGovernedWriteFieldsForTable } from '~/utils/governed-write';
import prisma from '~/utils/prisma';

import { dispatchResponsibilityKey } from './auto-dispatch-rules';
import { approveForDispatch } from './auto-material.service';
import {
  INSPECTION_REQUEST_STATUS,
  mapInspectionRequest,
  normalizeInspectionRequestText,
  parseInspectionRequestPriority,
  resolveInspectionRequestCurrentUserId,
} from './inspection-request';
import { buildScopedInspectionRequestWhere } from './inspection-request-scope';

type RequestBody = Record<string, unknown>;

const DISPATCH_PERMISSION_CODE = 'QMS:Inspection:Requests:Dispatch';
const DISPATCHABLE_STATUSES = [
  INSPECTION_REQUEST_STATUS.SUBMITTED,
  INSPECTION_REQUEST_STATUS.DISPATCHED,
];
const dispatchRequestSchema = z.object({
  dispatchRemark: z.string().optional(),
  inspectorId: z.string().min(1),
  priority: z.coerce.number().int().min(1).max(5).optional(),
});

export function parseInspectionRequestDispatchBody(input: unknown) {
  const result = dispatchRequestSchema.safeParse(input);
  if (!result.success) {
    throw new BusinessError('BAD_REQUEST', '派单参数无效', 400);
  }
  return result.data;
}

export const InspectionRequestDispatchService = {
  async ensureDispatchPermission(userinfo: UserSession) {
    const userId =
      userinfo.userId ||
      userinfo.id ||
      (await resolveInspectionRequestCurrentUserId(userinfo, prisma));
    const codes = userId
      ? await RbacService.getUserPermissionCodes(String(userId))
      : [];
    if (!codes.includes(DISPATCH_PERMISSION_CODE)) {
      throw new BusinessError('FORBIDDEN', '无派单权限', 403);
    }
  },

  async dispatchRequest(
    event: H3Event<EventHandlerRequest> | null,
    id: string,
    body: RequestBody,
    userinfo: UserSession,
    dataScope?: ResolvedDataScope,
    automatic?: {
      condition: string;
      expectedUpdatedAt?: Date;
      notify?: boolean;
      pendingName?: string;
      processId: null | string;
      responsibilityKey: null | string;
      ruleId: string;
      version: number;
    },
  ) {
    await this.ensureDispatchPermission(userinfo);

    const inspectorId = normalizeInspectionRequestText(body.inspectorId);
    const dispatcherId = await resolveInspectionRequestCurrentUserId(
      userinfo,
      prisma,
    );
    if (!inspectorId)
      throw new BusinessError('BAD_REQUEST', '检验员不能为空', 400);
    if (!dispatcherId)
      throw new BusinessError('BAD_REQUEST', '无法识别当前调度人', 400);

    // User-facing HTTP dispatch must fail closed when the middleware did not
    // resolve a scope; only the trusted Telegram/system path (event === null)
    // may continue without a request-domain scope.
    const isHttpEvent = Boolean(event && 'context' in event);
    const effectiveDataScope =
      dataScope ??
      (isHttpEvent
        ? { deptIds: [], module: 'inspection', scopeType: 'DEPT' as const }
        : undefined);
    const requestWhere = effectiveDataScope
      ? await buildScopedInspectionRequestWhere(
          { id, isDeleted: false },
          {
            dataScope: effectiveDataScope,
            user: {
              userId: String(userinfo.id || userinfo.userId || ''),
              username: userinfo.username,
            },
          },
        )
      : { id, isDeleted: false };
    const [request, inspector] = await Promise.all([
      prisma.qms_inspection_requests.findFirst({
        include: {
          materialRequest: { select: { status: true, requestedName: true } },
          work_order: { select: { projectName: true } },
        },
        where: requestWhere,
      }),
      UserService.findEligibleInspector(inspectorId),
    ]);
    if (!request) throw new BusinessError('NOT_FOUND', '报检任务不存在', 404);
    if (
      request.status !== INSPECTION_REQUEST_STATUS.SUBMITTED &&
      request.status !== INSPECTION_REQUEST_STATUS.DISPATCHED
    )
      throw new BusinessError(
        'BAD_REQUEST',
        '该报检任务当前状态不可派单或改派，请刷新后重试',
        400,
      );
    const pendingName = automatic?.pendingName;
    if (
      pendingName &&
      (request.category !== 'INCOMING' ||
        request.partId ||
        request.materialRequest?.status !== 'PENDING' ||
        request.materialRequest.requestedName !== pendingName)
    )
      throw new BusinessError('CONFLICT', '物料申请已变化', 409);
    if (!pendingName && request.materialRequest?.status === 'PENDING') {
      throw new BusinessError(
        'MATERIAL_APPROVAL_PENDING',
        'The material request is pending approval',
        409,
      );
    }
    if (request.materialRequest?.status === 'REJECTED') {
      throw new BusinessError(
        'MATERIAL_APPROVAL_REJECTED',
        'The material request was rejected',
        409,
      );
    }
    if (!request.partId && !pendingName) {
      throw new BusinessError(
        'MATERIAL_ID_REQUIRED',
        'The inspection request does not have a canonical material identity',
        409,
      );
    }
    if (request.partId) await PartMasterService.assertActive(request.partId);
    if (!inspector) throw new BusinessError('BAD_REQUEST', '检验员不存在', 400);

    // Automatic intent is an internal argument, never derived from the request body.
    if (
      automatic &&
      (!dataScope ||
        dispatcherId !== userinfo.id ||
        inspector.id !== inspectorId ||
        request.status !== 'SUBMITTED' ||
        request.inspectorId ||
        request.dispatchTaskId ||
        (automatic.expectedUpdatedAt &&
          request.updatedAt.getTime() !==
            automatic.expectedUpdatedAt.getTime()) ||
        request.processId !== automatic.processId ||
        dispatchResponsibilityKey(request) !== automatic.responsibilityKey)
    )
      throw new BusinessError('CONFLICT', '任务已变化', 409);

    const priority = parseInspectionRequestPriority(body.priority);
    const dispatchRemark =
      normalizeInspectionRequestText(body.dispatchRemark) || null;
    const isReassign = request.status === INSPECTION_REQUEST_STATUS.DISPATCHED;
    const dispatchedAt = new Date();
    const history = Array.isArray(request.dispatchHistory)
      ? request.dispatchHistory
      : [];
    const manualSource = isReassign ? 'REASSIGN' : 'MANUAL';
    const entry = {
      at: dispatchedAt.toISOString(),
      source: automatic ? 'AUTO' : manualSource,
      actor: userinfo.realName || userinfo.username || dispatcherId,
      inspector: inspector.realName || inspector.username || inspector.id,
      inspectorId: inspector.id,
      ...(automatic
        ? {
            ruleId: automatic.ruleId,
            condition: automatic.condition,
            process: request.processName,
            team:
              (request.responsibilityType === 'INTERNAL_DEPARTMENT'
                ? request.responsibleDepartment
                : request.supplierName) || '',
            processId: request.processId,
            responsibilityKey: automatic.responsibilityKey,
          }
        : {}),
    };
    const updated = await prisma.$transaction(async (tx) => {
      if (automatic) {
        // A locking read sees the latest committed version and holds the same
        // row that configuration changes update until both dispatch writes commit.
        // qms-arch-allow R-SCOPE-RAW: Only the global settings row is locked. The request update below retains its data scope.
        const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT id FROM qms_auto_dispatch_settings
          WHERE id = ${'inspection'} AND isEnabled = TRUE AND version = ${automatic.version}
          FOR UPDATE
        `);
        if (locked.length !== 1)
          throw new BusinessError('CONFLICT', '自动派单配置已变更', 409);
      }
      const material =
        automatic && pendingName
          ? await approveForDispatch(tx, {
              name: pendingName,
              actorId: dispatcherId,
              ruleId: automatic.ruleId,
              requestId: id,
            })
          : undefined;
      const result = await tx.qms_inspection_requests.updateMany({
        where: {
          ...requestWhere,
          ...(automatic
            ? {
                status: INSPECTION_REQUEST_STATUS.SUBMITTED,
                partId: request.partId,
                inspectorId: null,
                dispatchTaskId: null,
              }
            : { status: { in: DISPATCHABLE_STATUSES } }),
          updatedAt: request.updatedAt,
        },
        data: {
          ...material,
          dispatchedAt,
          dispatchHistory: [...history, entry],
          dispatcherId,
          dispatchRemark,
          inspectorId: inspector.id,
          priority,
          status: INSPECTION_REQUEST_STATUS.DISPATCHED,
        },
      });
      if (result.count === 0)
        throw new BusinessError(
          'BAD_REQUEST',
          '该报检任务状态已变化，请刷新后重试',
          400,
        );
      const sourceContext: AuthorizedSourceContext = {
        casVerified: true,
        dataScopeVerified: true,
        source: { id, model: 'qms_inspection_requests' },
        transaction: tx,
      };
      const dispatchTaskId = await upsertDispatchTask(tx, {
        assignorId: dispatcherId,
        inspectorId: inspector.id,
        priority,
        request,
        sourceContext,
      });
      // qms-arch-allow R-SCOPE: dispatch commit; the request row was
      // CAS-guarded by the updateMany above in the same transaction.
      return tx.qms_inspection_requests.update({
        data: { dispatchTaskId },
        include: {
          dispatcher: { select: { realName: true, username: true } },
          inspector: { select: { realName: true, username: true } },
          materialRequest: {
            select: { requestedName: true, status: true },
          },
          process: { select: { name: true } },
        },
        where: { id },
      });
    });

    const manualTemplate = isReassign
      ? '改派报检任务: {{requestNo}}'
      : '派发报检任务: {{requestNo}}';
    await recordBusinessAuditLog(event, {
      action: 'UPDATE',
      detailsTemplate: automatic ? '自动派单: {{requestNo}}' : manualTemplate,
      detailsVariables: { requestNo: updated.requestNo },
      targetId: String(updated.id),
      targetType: 'inspection_request',
      userId: userinfo.id,
    });
    const mapped = mapInspectionRequest(updated);
    if (automatic?.notify !== false)
      void WxSubscribeMessageService.sendDispatchAssigned({
        dispatcher: automatic
          ? '系统自动派单'
          : updated.dispatcher?.realName ||
            updated.dispatcher?.username ||
            '系统',
        openid: inspector.wxOpenId,
        partName: mapped.partName,
        projectName: request.work_order?.projectName || mapped.workOrderNumber,
        requestNo: mapped.requestNo,
        workOrderNumber: mapped.workOrderNumber,
      });
    return mapped;
  },
};

async function upsertDispatchTask(
  tx: Prisma.TransactionClient,
  options: {
    assignorId: string;
    inspectorId: string;
    priority: number;
    request: {
      dispatchTaskId?: null | string;
      id: string;
      requestNo: string;
      workOrderNumber: string;
    };
    sourceContext: AuthorizedSourceContext;
  },
) {
  if (
    options.sourceContext.transaction !== tx ||
    !options.sourceContext.casVerified
  ) {
    throw new BusinessError('FORBIDDEN', '派生派单写入缺少授权上下文', 403);
  }
  const data = buildDispatchTaskUpdateData(options);
  if (!options.request.dispatchTaskId) {
    const task = await tx.qms_task_dispatches.create({
      data: buildDispatchTaskCreateData(options),
    });
    return task.id;
  }

  // qms-arch-allow R-SCOPE: dispatch task promotion; the id is derived from
  // the dispatched request and the write is state-guarded (DISPATCHED only).
  const updated = await tx.qms_task_dispatches.updateMany({
    data,
    where: {
      id: options.request.dispatchTaskId,
      status: TASK_DISPATCH_STATUS.DISPATCHED,
    },
  });
  if (updated.count === 0) {
    throw new BusinessError(
      'BAD_REQUEST',
      '关联派单任务已开始处理，不能改派',
      400,
    );
  }
  return options.request.dispatchTaskId;
}

function buildDispatchTaskUpdateData(options: {
  assignorId: string;
  inspectorId: string;
  priority: number;
  request: { id: string; requestNo: string; workOrderNumber: string };
}) {
  return {
    assigneeId: options.inspectorId,
    assignorId: options.assignorId,
    content: JSON.stringify({
      inspectionRequestId: options.request.id,
      requestNo: options.request.requestNo,
      workOrderNumber: options.request.workOrderNumber,
    }),
    priority: options.priority,
    status: TASK_DISPATCH_STATUS.DISPATCHED,
    title: `报检任务 ${options.request.requestNo}`,
  };
}

function buildDispatchTaskCreateData(options: {
  assignorId: string;
  inspectorId: string;
  priority: number;
  request: { id: string; requestNo: string; workOrderNumber: string };
}) {
  const taskCreateData = {
    assigneeId: options.inspectorId,
    assignorId: options.assignorId,
    content: JSON.stringify({
      inspectionRequestId: options.request.id,
      requestNo: options.request.requestNo,
      workOrderNumber: options.request.workOrderNumber,
    }),
    priority: options.priority,
    status: TASK_DISPATCH_STATUS.DISPATCHED,
    title: `报检任务 ${options.request.requestNo}`,
    type: 'INSPECTION_REQUEST',
  };
  return {
    ...taskCreateData,
    ...buildGovernedWriteFieldsForTable('qms_task_dispatches', taskCreateData),
  };
}
