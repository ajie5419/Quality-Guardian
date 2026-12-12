import type { qms_inspection_requests as RequestRow } from '@prisma/client';

import type { PendingMaterial } from './auto-material.service';

import { logApiError } from '~/utils/api-logger';
import prisma from '~/utils/prisma';

import {
  dispatchActor,
  resolveDispatchTarget,
  SETTINGS_ID,
} from './auto-dispatch-config.service';
import {
  dispatchResponsibilityKey,
  matchDispatchRule,
} from './auto-dispatch-rules';
import { requireMaterialApproval } from './auto-material.service';
import { InspectionRequestDispatchService } from './inspection-request-dispatch.service';

/** The caller supplies a persisted request, never client-provided matching fields. */
export async function tryAutoDispatch(
  request: RequestRow & { materialRequest?: null | PendingMaterial },
  batch?: { notify: boolean; ruleId: string; version: number },
) {
  const pendingName =
    !request.partId &&
    request.category === 'INCOMING' &&
    request.materialRequest?.status === 'PENDING'
      ? request.materialRequest.requestedName
      : undefined;
  if (
    request.status !== 'SUBMITTED' ||
    request.inspectorId ||
    request.dispatchTaskId ||
    (!request.partId && !pendingName)
  )
    return null;
  const { processId, id } = request;
  const responsibilityKey = dispatchResponsibilityKey(request);
  let source = 'UNMATCHED';
  let ruleId = '';
  let reason = '未匹配启用的规则';
  try {
    const settings = await prisma.qms_auto_dispatch_settings.findUnique({
      where: { id: SETTINGS_ID },
    });
    if (!settings?.isEnabled || (batch && batch.version !== settings.version))
      return null;
    const candidates = await prisma.qms_auto_dispatch_rules.findMany({
      where: {
        isEnabled: true,
        teamId: null,
        OR: [
          ...(responsibilityKey
            ? [{ responsibilityKey, processId: null }]
            : []),
          ...(processId ? [{ processId, responsibilityKey: null }] : []),
          ...(responsibilityKey && processId
            ? [{ responsibilityKey, processId }]
            : []),
        ],
      },
    });
    const rule = matchDispatchRule(candidates, {
      processId,
      responsibilityKey,
    });
    if (rule) {
      if (batch && batch.ruleId !== rule.id) return null;
      if (pendingName) {
        if (!rule.isAutoApprovalEnabled) return null;
        await requireMaterialApproval(rule.updatedBy);
      }
      ruleId = rule.id;
      reason = '规则管理员已停用或权限不足';
      const { actor, scope } = await dispatchActor(rule.updatedBy);
      reason = '工序、班组或检验员已失效';
      const target = await resolveDispatchTarget(rule);
      reason = '任务或配置已变更，或派单执行失败';
      return await InspectionRequestDispatchService.dispatchRequest(
        null,
        id,
        { inspectorId: rule.inspectorId, priority: request.priority },
        actor,
        scope,
        {
          ruleId,
          condition: target.condition,
          pendingName,
          expectedUpdatedAt: request.updatedAt,
          notify: batch?.notify ?? true,
          version: settings.version,
          processId,
          responsibilityKey,
        },
      );
    }
  } catch (error) {
    source = 'FALLBACK';
    logApiError('inspection-auto-dispatch', error, { id });
    if (!ruleId) reason = '自动派单暂不可用';
  }

  // A previewed batch or pending application must never replace previous history on failure.
  if (batch || pendingName) return null;
  // A concurrent human dispatch wins. Never overwrite its history or send a pending alert.
  try {
    const entry = {
      at: new Date().toISOString(),
      source,
      ruleId,
      reason,
    };
    const where = {
      id,
      isDeleted: false,
      inspectorId: null,
      dispatchTaskId: null,
      status: 'SUBMITTED' as const,
      updatedAt: request.updatedAt,
    };
    const result = await prisma.qms_inspection_requests.updateMany({
      where,
      data: { dispatchHistory: [entry] },
    });
    if (!result.count) return { skipped: true as const };
  } catch (error) {
    logApiError('inspection-auto-dispatch-fallback', error, { id });
  }
  return null;
}
