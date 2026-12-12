import { z } from 'zod';

const id = z.string().trim().min(1).max(191);
const condition = z.object({ processId: id.nullable(), teamId: id.nullable() });
const version = z.number().int().nonnegative();

export const autoDispatchCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('switch'), isEnabled: z.boolean(), version }),
  z.object({ action: z.literal('delete'), id, version }),
  condition.extend({ action: z.literal('preview') }),
  condition.extend({
    action: z.literal('save'),
    isEnabled: z.boolean(),
    id: id.optional(),
    inspectorId: id,
    remark: z.string().trim().max(300).default(''),
    version,
  }),
]);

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
      (rule.teamId && rule.teamId !== input.teamId) ||
      (rule.processId && rule.processId !== input.processId)
    )
      continue;
    const rank = (rule.teamId ? 2 : 0) + (rule.processId ? 1 : 0);
    if (rank > score) {
      best = rule;
      score = rank;
    }
  }
  return best;
}
