import type { Prisma } from '@prisma/client';

import { INSPECTION_MATERIAL_PERMISSION_CODES } from '@qgs/shared';
import { PartMasterService } from '~/modules/part-master';
import { RbacService } from '~/modules/rbac';
import { recordBusinessAuditLog } from '~/modules/system-log';
import { BusinessError } from '~/utils/business-error';

export async function requireMaterialApproval(userId: string) {
  const codes = await RbacService.getUserPermissionCodes(userId);
  if (!codes.includes(INSPECTION_MATERIAL_PERMISSION_CODES.APPROVE))
    throw new BusinessError('FORBIDDEN', '自动审批需要物料审核通过权限', 403);
}

export interface PendingMaterial {
  requestedName: string;
  status: string;
}

/** Commit the material identity, approval and dispatch together or keep the application pending. */
export async function approveForDispatch(
  tx: Prisma.TransactionClient,
  input: {
    actorId: string;
    name: string;
    requestId: string;
    ruleId: string;
  },
) {
  const { requestId, name, ruleId, actorId } = input;
  const { part, mode } = await PartMasterService.resolveAutomaticName(
    name,
    ruleId,
    tx,
  );
  const result = await tx.qms_inspection_material_requests.updateMany({
    where: {
      inspectionRequestId: requestId,
      status: 'PENDING',
      requestedName: name,
    },
    data: {
      resolutionMode: mode,
      resolvedPartId: part.id,
      resolvedPartName: part.name,
      reviewedAt: new Date(),
      reviewedById: actorId,
      status: 'APPROVED',
      reviewRemark: `自动派单规则 ${ruleId} 自动审批`,
    },
  });
  if (result.count !== 1)
    throw new BusinessError('CONFLICT', '物料申请状态已变化', 409);
  await recordBusinessAuditLog(
    null,
    {
      userId: actorId,
      action: 'UPDATE',
      targetType: 'inspection_request',
      targetId: requestId,
      detailsTemplate: '自动审批物料 {{name}}（{{mode}}），派单规则 {{ruleId}}',
      detailsVariables: { name, mode, ruleId },
    },
    tx,
  );
  return { partId: part.id, partName: part.name };
}
