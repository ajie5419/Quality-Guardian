import { requestClient } from '#/api/request';

import { QMS_API } from './constants';

export interface DispatchCondition {
  processId: null | string;
  responsibilityKey: null | string;
}

export interface DispatchRule extends DispatchCondition {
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
