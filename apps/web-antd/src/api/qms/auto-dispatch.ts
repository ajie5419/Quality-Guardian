import { requestClient } from '#/api/request';

import { QMS_API } from './constants';

export interface DispatchCondition {
  processId: null | string;
  responsibilityKey: null | string;
}

export interface DispatchRule extends DispatchCondition {
  isAutoApprovalEnabled: boolean;
  isEnabled: boolean;
  id?: string;
  inspectorId: string;
  remark: string;
}

export interface DispatchOption {
  label: string;
  value: string;
}

export interface DispatchConfig {
  isEnabled: boolean;
  inspectors: DispatchOption[];
  processes: DispatchOption[];
  rules: DispatchRule[];
  teams: DispatchOption[];
  version: number;
}

const path = `${QMS_API.INSPECTION_REQUESTS}/auto-dispatch`;
export const getDispatchConfig = () => requestClient.get<DispatchConfig>(path);
export const previewDispatch = (condition: DispatchCondition) =>
  requestClient.post<{ message: string }>(path, {
    action: 'preview',
    ...condition,
  });
export type DispatchChange =
  | (DispatchRule & { action: 'save' })
  | { action: 'delete'; id: string }
  | { action: 'switch'; isEnabled: boolean };
export const changeDispatchConfig = (change: DispatchChange, version: number) =>
  requestClient.post(path, { ...change, version });

export interface BacklogItem {
  id: string;
  requestNo: string;
  partName: string;
  updatedAt: string;
  approve?: boolean;
  condition?: string;
  inspector?: string;
  ruleId?: string;
  reason: string;
}
export interface BacklogPage {
  next?: null | string;
  version: number;
  total: number;
  items: BacklogItem[];
}
export interface BacklogResult {
  completed: string[];
  approved: number;
  skipped: number;
}
const backlogPath = `${path}-backlog`;
export const previewBacklog = (after?: string) =>
  requestClient.post<BacklogPage>(backlogPath, { action: 'preview', after });
export const executeBacklog = (
  version: number,
  rows: BacklogItem[],
  notify: boolean,
) =>
  requestClient.post<BacklogResult>(backlogPath, {
    action: 'execute',
    version,
    notify,
    confirmed: true,
    items: rows.map(({ id, ruleId, updatedAt, approve }) => ({
      id,
      ruleId,
      updatedAt,
      approve,
    })),
  });
