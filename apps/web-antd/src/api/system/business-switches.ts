import { requestClient } from '#/api/request';

export interface WorkOrderSwitch {
  isEnabled: boolean;
  version: number;
}

const path = '/system/business-switches';
export const getWorkOrderSwitch = () =>
  requestClient.get<WorkOrderSwitch>(path);

export const changeWorkOrderSwitch = (target: WorkOrderSwitch) =>
  requestClient.post<WorkOrderSwitch>(path, { ...target, confirmed: true });
