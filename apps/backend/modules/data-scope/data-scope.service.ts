import { Prisma } from '@prisma/client';
import { isDataScopeV2Enabled } from '~/modules/rbac/rbac-config';
import { BusinessError } from '~/utils/business-error';
import { getDataScopeConfig } from '~/utils/module-loader';
import prisma from '~/utils/prisma';

export type DataScopeType = 'ALL' | 'DEPT' | 'SELF';

export interface ResolvedDataScope {
  deptIds: string[];
  module: string;
  scopeType: DataScopeType;
}

interface UserContext {
  userId: string;
  username?: string;
}

type ResolvedScopeInput = Partial<
  Pick<ResolvedDataScope, 'deptIds' | 'scopeType'>
>;

// Prisma where inputs use union types for AND (array or single object);
// an index-signature-friendly shape keeps buildScopedWhere generic.
type ScopedWhere = {
  [key: string]: unknown;
  AND?: unknown;
};

function toStringArray(raw: null | string) {
  if (!raw) return [] as string[];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

const DATA_SCOPE_TTL_MS = 60_000;
const scopeCache = new Map<
  string,
  { expiresAt: number; value: { deptIds: string[]; scopeType: DataScopeType } }
>();

export function clearDataScopeCache() {
  scopeCache.clear();
}

function getCachedScope(cacheKey: string) {
  const cached = scopeCache.get(cacheKey);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    scopeCache.delete(cacheKey);
    return null;
  }
  return {
    deptIds: [...cached.value.deptIds],
    scopeType: cached.value.scopeType,
  };
}

function setCachedScope(
  cacheKey: string,
  value: { deptIds: string[]; scopeType: DataScopeType },
) {
  scopeCache.set(cacheKey, {
    expiresAt: Date.now() + DATA_SCOPE_TTL_MS,
    value: {
      deptIds: [...value.deptIds],
      scopeType: value.scopeType,
    },
  });
}

async function getUserRoleIds(userId: string, user: null | { roleId: string }) {
  if (!user) return [] as string[];

  const v2Links = await prisma.rbac_user_roles.findMany({
    where: { userId },
    select: { roleId: true },
  });
  const roleIds = v2Links.length > 0 ? v2Links.map((row) => row.roleId) : [];

  return roleIds.length > 0 ? roleIds : [user.roleId];
}

async function computeScope(
  userId: string,
  module: string,
): Promise<{ deptIds: string[]; scopeType: DataScopeType }> {
  const user = await prisma.users.findFirst({
    where: { id: userId, isDeleted: false },
    select: { department: true, roleId: true },
  });

  const roleIds = await getUserRoleIds(userId, user);
  if (roleIds.length === 0) {
    return user?.department
      ? { scopeType: 'DEPT', deptIds: [user.department] }
      : { scopeType: 'SELF', deptIds: [] };
  }

  const policies = await prisma.data_permission_policies.findMany({
    where: {
      roleId: { in: roleIds },
      module,
      isDeleted: false,
    },
    select: { scopeType: true, deptIds: true },
  });

  if (policies.length === 0) {
    return user?.department
      ? { scopeType: 'DEPT', deptIds: [user.department] }
      : { scopeType: 'SELF', deptIds: [] };
  }

  if (policies.some((policy) => policy.scopeType === 'ALL')) {
    return { scopeType: 'ALL', deptIds: [] };
  }

  const deptIds = policies.flatMap((policy) => toStringArray(policy.deptIds));
  if (deptIds.length > 0) {
    return { scopeType: 'DEPT', deptIds: [...new Set(deptIds)] };
  }

  return { scopeType: 'SELF', deptIds: [] };
}

async function resolveScope(
  userId: string,
  module: string,
): Promise<{ deptIds: string[]; scopeType: DataScopeType }> {
  if (!isDataScopeV2Enabled()) {
    return { scopeType: 'ALL', deptIds: [] };
  }

  const cacheKey = `${userId}:${module}`;
  const cached = getCachedScope(cacheKey);
  if (cached) return cached;

  const resolved = await computeScope(userId, module);
  setCachedScope(cacheKey, resolved);
  return resolved;
}

function buildFieldFilter(
  fields: string[],
  valueBuilder: (field: string) => unknown,
) {
  const filters = fields.map((field) => {
    const value = valueBuilder(field);
    if (field.includes('.')) {
      const segments = field.split('.');
      let node: Record<string, unknown> = {
        [segments[segments.length - 1]]: value,
      };
      for (let index = segments.length - 2; index >= 0; index -= 1) {
        node = { [segments[index]]: node };
      }
      return node;
    }
    return { [field]: value };
  });
  if (filters.length === 1) {
    return filters[0];
  }
  return { OR: filters };
}

function isIdentityField(field: string) {
  return (
    field === 'createdBy' ||
    field === 'id' ||
    field === 'updatedBy' ||
    field.endsWith('Id') ||
    field.endsWith('_id')
  );
}

function combineWhere<T extends ScopedWhere>(
  baseWhere: T,
  filter: Record<string, unknown>,
): T {
  return {
    AND: [baseWhere, filter],
  } as T;
}

export const DataScopeService = {
  async getScopeForModule(userId: string, module: string) {
    return resolveScope(userId, module);
  },

  async getDeptCandidates(deptIds: string[]) {
    const departments = await prisma.departments.findMany({
      where: { id: { in: deptIds }, isDeleted: false },
      select: { name: true },
    });
    const deptNames = departments
      .map((dept) => dept.name)
      .filter((name) => typeof name === 'string' && name.trim() !== '');
    return [...new Set([...deptIds, ...deptNames])];
  },

  async buildScopedWhere<T extends ScopedWhere>(
    module: string,
    baseWhere: T,
    user: UserContext,
    resolvedScope?: ResolvedScopeInput,
    model?: string,
  ): Promise<T> {
    const config = getDataScopeConfig(module);
    if (!config) {
      throw new BusinessError(
        'FORBIDDEN',
        `数据范围策略缺失，拒绝访问: ${module}`,
        403,
      );
    }
    // One module can span tables with different column names. Select the
    // field list declared for this model so a shared module scope never
    // filters on a column the target table does not have.
    const deptFields =
      (model && config.deptFieldsByModel?.[model]) || config.deptFields;
    const selfFields =
      (model && config.selfFieldsByModel?.[model]) || config.selfFields;

    const { scopeType, deptIds } =
      resolvedScope ?? (await resolveScope(user.userId, module));

    if (!scopeType) {
      throw new BusinessError(
        'FORBIDDEN',
        `数据范围无法解析，拒绝访问: ${module}`,
        403,
      );
    }

    if (scopeType === 'ALL') {
      return baseWhere;
    }

    if (scopeType === 'DEPT') {
      const deptCandidates = await this.getDeptCandidates(deptIds);

      return combineWhere(
        baseWhere,
        buildFieldFilter(deptFields, (field) => ({
          in: isIdentityField(field) ? deptIds : deptCandidates,
        })),
      );
    }

    if (config.selfFallsBackToDept) {
      const deptCandidates = await this.getDeptCandidates(deptIds);
      if (deptCandidates.length === 0) {
        return combineWhere(
          baseWhere,
          buildFieldFilter(selfFields, (field) =>
            isIdentityField(field) ? user.userId : user.username || '',
          ),
        );
      }

      return combineWhere(
        baseWhere,
        buildFieldFilter(deptFields, (field) => ({
          in: isIdentityField(field) ? deptIds : deptCandidates,
        })),
      );
    }

    return combineWhere(
      baseWhere,
      buildFieldFilter(selfFields, (field) =>
        isIdentityField(field) ? user.userId : user.username || '',
      ),
    );
  },

  async buildInspectionWhere(
    baseWhere: Prisma.quality_recordsWhereInput,
    user: UserContext,
    resolvedScope?: ResolvedScopeInput,
  ): Promise<Prisma.quality_recordsWhereInput> {
    return this.buildScopedWhere('inspection', baseWhere, user, resolvedScope);
  },

  async buildSupplierWhere(
    baseWhere: Prisma.suppliersWhereInput,
    user: UserContext,
    resolvedScope?: ResolvedScopeInput,
  ): Promise<Prisma.suppliersWhereInput> {
    return this.buildScopedWhere('supplier', baseWhere, user, resolvedScope);
  },

  async buildAfterSalesWhere(
    baseWhere: Prisma.after_salesWhereInput,
    user: UserContext,
    resolvedScope?: ResolvedScopeInput,
  ): Promise<Prisma.after_salesWhereInput> {
    return this.buildScopedWhere('after-sales', baseWhere, user, resolvedScope);
  },

  async buildQualityLossWhere(
    baseWhere: Prisma.quality_lossesWhereInput,
    user: UserContext,
    resolvedScope?: ResolvedScopeInput,
  ): Promise<Prisma.quality_lossesWhereInput> {
    return this.buildScopedWhere(
      'quality-loss',
      baseWhere,
      user,
      resolvedScope,
    );
  },

  async buildQualityLossIndexWhere(
    baseWhere: Prisma.quality_loss_indexWhereInput,
    user: UserContext,
    resolvedScope?: ResolvedScopeInput,
  ): Promise<Prisma.quality_loss_indexWhereInput> {
    return this.buildScopedWhere(
      'quality-loss',
      baseWhere,
      user,
      resolvedScope,
    );
  },

  async buildWorkOrderWhere(
    baseWhere: Prisma.work_ordersWhereInput,
    user: UserContext,
    resolvedScope?: ResolvedScopeInput,
  ): Promise<Prisma.work_ordersWhereInput> {
    const scope =
      resolvedScope ?? (await resolveScope(user.userId, 'work-order'));
    if (scope.scopeType === 'SELF' && (scope.deptIds ?? []).length === 0) {
      return { AND: [baseWhere, { division: { in: [] } }] };
    }
    return this.buildScopedWhere('work-order', baseWhere, user, scope);
  },
};
