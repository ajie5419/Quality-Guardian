import { defineEventHandler, readBody, setHeader } from 'h3';
import { authorizeWrite } from '~/modules/rbac';
import { changeWorkOrderSwitch } from '~/modules/work-order/work-order-switch.service';
import { logApiError } from '~/utils/api-logger';
import { businessErrorResponse, isBusinessError } from '~/utils/business-error';
import {
  internalServerErrorResponse,
  useResponseSuccess,
} from '~/utils/response';

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store');
  try {
    const user = await authorizeWrite(event, 'System:BusinessSwitches:Edit');
    return useResponseSuccess(
      await changeWorkOrderSwitch(event, user, await readBody(event)),
    );
  } catch (error) {
    if (isBusinessError(error)) return businessErrorResponse(event, error);
    logApiError('work-order-switch', error, undefined, event);
    return internalServerErrorResponse(event, '工单接管设置操作失败');
  }
});
