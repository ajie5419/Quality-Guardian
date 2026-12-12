import { PERMISSION_CODES } from '@qgs/shared';
import { z } from 'zod';
import { authorizeWrite } from '~/modules/rbac';
import { defineQmsWorkOrderWrite } from '~/modules/work-order/work-order-managed-externally';
import { WorkOrderRouteService } from '~/modules/work-order/work-order-route.service';
import { logApiError } from '~/utils/api-logger';
import { getCurrentUser } from '~/utils/current-user';
import { defineValidatedHandler } from '~/utils/define-validated-handler';
import { parseNonEmptyIdList } from '~/utils/id-list';
import {
  badRequestResponse,
  internalServerErrorResponse,
  useResponseSuccess,
} from '~/utils/response';

const bodySchema = z.object({ ids: z.unknown().optional() }).passthrough();

const handler = defineValidatedHandler(bodySchema, async (event, body) => {
  await authorizeWrite(event, PERMISSION_CODES.QMS.WORK_ORDER.DELETE);
  const userinfo = getCurrentUser(event);

  try {
    const ids = parseNonEmptyIdList(body.ids);
    if (!ids) return badRequestResponse(event, '请提供有效的 ID 列表');
    return useResponseSuccess(
      await WorkOrderRouteService.batchDelete(event, ids, userinfo),
    );
  } catch (error) {
    logApiError('batch-delete', error, undefined, event);
    return internalServerErrorResponse(event, '批量删除失败');
  }
});

export default defineQmsWorkOrderWrite(handler);
