import { INSPECTION_REQUEST_PERMISSION_CODES } from '@qgs/shared';
import { defineEventHandler } from 'h3';
import { readAutoDispatchConfig } from '~/modules/inspection/auto-dispatch-config.service';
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
    return useResponseSuccess(await readAutoDispatchConfig(user));
  } catch (error) {
    if (isBusinessError(error)) return businessErrorResponse(event, error);
    logApiError('auto-dispatch-config', error, undefined, event);
    return internalServerErrorResponse(event, '自动派单配置操作失败');
  }
});
