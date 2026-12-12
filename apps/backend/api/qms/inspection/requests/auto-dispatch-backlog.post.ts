import { INSPECTION_REQUEST_PERMISSION_CODES } from '@qgs/shared';
import { defineEventHandler, readBody } from 'h3';
import { dispatchBacklog } from '~/modules/inspection/auto-dispatch-backlog.service';
import { authorizeWrite } from '~/modules/rbac';
import { logApiError } from '~/utils/api-logger';
import { businessErrorResponse, isBusinessError } from '~/utils/business-error';
import {
  internalServerErrorResponse,
  useResponseSuccess,
} from '~/utils/response';

export default defineEventHandler(async (event) => {
  try {
    const user = await authorizeWrite(
      event,
      INSPECTION_REQUEST_PERMISSION_CODES.DISPATCH,
    );
    return useResponseSuccess(
      await dispatchBacklog(event, user, await readBody(event)),
    );
  } catch (error) {
    if (isBusinessError(error)) return businessErrorResponse(event, error);
    logApiError('auto-dispatch-backlog', error, undefined, event);
    return internalServerErrorResponse(event, '历史待派单处理失败');
  }
});
