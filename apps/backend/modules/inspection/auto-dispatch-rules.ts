import { z } from 'zod';

const id = z.string().trim().min(1).max(191);
const condition = z.object({
  processId: id.nullable(),
  responsibilityKey: z
    .string()
    .regex(/^(?:INTERNAL_DEPARTMENT|SUPPLIER|OUTSOURCING_UNIT):.{1,191}$/u)
    .nullable(),
});
const version = z.number().int().nonnegative();

export const autoDispatchCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('switch'), isEnabled: z.boolean(), version }),
  z.object({ action: z.literal('delete'), id, version }),
  condition.extend({ action: z.literal('preview') }),
  condition.extend({
    action: z.literal('save'),
    isAutoApprovalEnabled: z.boolean().default(false),
    isEnabled: z.boolean(),
    id: id.optional(),
    inspectorId: id,
    remark: z.string().trim().max(300).default(''),
    version,
  }),
]);

/** Match V2's persisted responsibility, never the external process's default department. */
export function dispatchResponsibilityKey(row: {
  responsibilityType: null | string;
  responsibleDepartmentId: null | string;
  supplierId: null | string;
}) {
  const { responsibilityType: type, responsibleDepartmentId, supplierId } = row;
  if (type === 'INTERNAL_DEPARTMENT' && responsibleDepartmentId)
    return `${type}:${responsibleDepartmentId}`;
  if ((type === 'SUPPLIER' || type === 'OUTSOURCING_UNIT') && supplierId)
    return `${type}:${supplierId}`;
  return null;
}

type Condition = z.infer<typeof condition>;

/** A combined rule always wins, then team, then process. Never use names. */
export function matchDispatchRule<T extends Condition & { isEnabled: boolean }>(
  rules: T[],
  input: Condition,
) {
  let best: T | undefined;
  let score = 0;
  for (const rule of rules) {
    if (
      !rule.isEnabled ||
      (rule.responsibilityKey &&
        rule.responsibilityKey !== input.responsibilityKey) ||
      (rule.processId && rule.processId !== input.processId)
    )
      continue;
    const rank = (rule.responsibilityKey ? 2 : 0) + (rule.processId ? 1 : 0);
    if (rank > score) {
      best = rule;
      score = rank;
    }
  }
  return best;
}
