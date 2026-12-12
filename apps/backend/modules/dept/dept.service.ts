import type { Prisma } from '@prisma/client';
import type { DeptTreeNode } from '~/modules/dept/dept-tree';
import type { UpdatedAtCursor } from '~/utils/query-helpers';

import { createId } from '@paralleldrive/cuid2';
import { buildDeptTree } from '~/modules/dept/dept-tree';
import { createModuleLogger } from '~/utils/logger';
import prisma from '~/utils/prisma';
import { buildUpdatedAtCursorWhere } from '~/utils/query-helpers';
import { redis } from '~/utils/redis';

const logger = createModuleLogger('DeptService');

type DepartmentReadClient = Pick<Prisma.TransactionClient, 'departments'>;

export interface ActiveDepartmentIdentity {
  businessUnit: null | string;
  id: string;
  name: string;
}

export interface CreateDeptDto {
  businessUnit?: string;
  description?: string;
  name: string;
  parentId?: string;
  status?: number;
  sort?: number;
}

export interface UpdateDeptDto {
  businessUnit?: string;
  description?: string;
  name?: string;
  parentId?: string;
  status?: number;
  sort?: number;
}

interface DeptItem {
  createdAt?: Date | string;
  description?: null | string;
  id: string;
  name: string;
  parentId?: null | string;
  businessUnit?: null | string;
  status?: number | string; // Adjusted to match Prisma
  sort?: null | number;
}

export const DeptService = {
  /**
   * Read-only incremental feed for the fulfillment sync. Deliberately
   * includes soft-deleted rows so the consumer can replicate deletions.
   */
  async listSyncPage(cursor: undefined | UpdatedAtCursor, take: number) {
    return prisma.departments.findMany({
      where: buildUpdatedAtCursorWhere(cursor, (afterKey) => ({
        id: { gt: afterKey },
      })),
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        isDeleted: true,
        name: true,
        parentId: true,
        status: true,
        updatedAt: true,
      },
      take,
    });
  },

  async listActiveOptions(keyword = '', limit: null | number = 100) {
    const normalizedKeyword = keyword.trim();
    const departments = await prisma.departments.findMany({
      where: {
        isDeleted: false,
        status: 1,
        ...(normalizedKeyword ? { name: { contains: normalizedKeyword } } : {}),
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
      take: limit ?? undefined,
    });
    return departments.map((department) => ({
      label: department.name,
      value: department.id,
    }));
  },

  async findActiveById(id: string, client: DepartmentReadClient = prisma) {
    return client.departments.findFirst({
      where: { id: id.trim(), isDeleted: false, status: 1 },
      select: { businessUnit: true, id: true, name: true },
    });
  },

  async findActiveByIdsOrNames(
    input: {
      ids?: ReadonlyArray<null | string | undefined>;
      names?: ReadonlyArray<null | string | undefined>;
    },
    client: DepartmentReadClient = prisma,
  ): Promise<ActiveDepartmentIdentity[]> {
    const ids = [
      ...new Set(
        (input.ids ?? []).map((id) => String(id || '').trim()).filter(Boolean),
      ),
    ];
    const names = [
      ...new Set(
        (input.names ?? [])
          .map((name) => String(name || '').trim())
          .filter(Boolean),
      ),
    ];
    if (ids.length === 0 && names.length === 0) return [];
    return client.departments.findMany({
      where: {
        isDeleted: false,
        status: 1,
        OR: [
          ...(ids.length > 0 ? [{ id: { in: ids } }] : []),
          ...(names.length > 0 ? [{ name: { in: names } }] : []),
        ],
      },
      select: { businessUnit: true, id: true, name: true },
    }) as Promise<ActiveDepartmentIdentity[]>;
  },

  async findActiveByNameContains(
    keyword: ReadonlyArray<string> | string,
    client: DepartmentReadClient = prisma,
  ): Promise<ActiveDepartmentIdentity[]> {
    const input: ReadonlyArray<string> =
      typeof keyword === 'string' ? [keyword] : keyword;
    const keywords = [
      ...new Set(input.map((item) => item.trim()).filter(Boolean)),
    ];
    if (keywords.length === 0) return [];
    return client.departments.findMany({
      where: {
        isDeleted: false,
        OR: keywords.map((name) => ({ name: { contains: name } })),
        status: 1,
      },
      select: { businessUnit: true, id: true, name: true },
    }) as Promise<ActiveDepartmentIdentity[]>;
  },

  async resolveActiveNamesByIds(
    ids: ReadonlyArray<null | string | undefined>,
    client: DepartmentReadClient = prisma,
  ): Promise<Map<string, string>> {
    const departments = await this.findActiveByIdsOrNames({ ids }, client);
    return new Map<string, string>(
      departments.map((department) => [department.id, department.name]),
    );
  },

  /**
   * Get all departments as a tree
   */
  async findAll(): Promise<Array<DeptTreeNode<DeptItem>>> {
    // Cache key: qms:dept:tree
    const cached = await redis.get('qms:dept:tree');
    if (cached) {
      logger.debug({ cacheKey: 'qms:dept:tree' }, 'Department cache hit');
      return cached as Array<DeptTreeNode<DeptItem>>;
    }

    const result = await (async () => {
      const departments = await prisma.departments.findMany({
        where: { isDeleted: false },
        orderBy: { sort: 'asc' },
      });

      return buildDeptTree(departments);
    })();

    logger.debug({ cacheKey: 'qms:dept:tree' }, 'Department cache miss');
    await redis.set('qms:dept:tree', result, 3600 * 24);
    return result;
  },

  async findActiveTree(): Promise<Array<DeptTreeNode<DeptItem>>> {
    const departments = await prisma.departments.findMany({
      where: { isDeleted: false, status: 1 },
      orderBy: { sort: 'asc' },
      select: { id: true, name: true, parentId: true },
    });
    return buildDeptTree(departments as DeptItem[]);
  },

  async findVehicleSobuIds() {
    const rows = await prisma.departments.findMany({
      select: { id: true },
      where: {
        isDeleted: false,
        name: { contains: '车辆' },
        AND: [{ name: { contains: 'SOBU' } }],
      },
    });
    return rows.map((item) => item.id).filter(Boolean);
  },

  /**
   * Create a new department
   */
  async create(data: CreateDeptDto) {
    await redis.del('qms:dept:tree');
    const newDept = await prisma.departments.create({
      data: {
        id: `dept-${createId()}`,
        name: data.name,
        parentId: data.parentId || '0',
        businessUnit: data.businessUnit || null,
        description: data.description || null,
        status: data.status ?? 1,
        sort: Number(data.sort || 0),
        isDeleted: false,
        updatedAt: new Date(),
      },
    });
    return newDept;
  },

  /**
   * Update a department
   */
  async update(id: string, data: UpdateDeptDto) {
    await redis.del('qms:dept:tree');
    const updateData: Record<string, unknown> = {
      updatedAt: new Date(),
    };

    if (data.businessUnit !== undefined)
      updateData.businessUnit = data.businessUnit;
    if (data.description !== undefined)
      updateData.description = data.description;
    if (data.name !== undefined) updateData.name = data.name;

    if (data.status !== undefined) updateData.status = data.status;
    if (data.parentId !== undefined) updateData.parentId = data.parentId;
    if (data.sort !== undefined) updateData.sort = Number(data.sort);

    await prisma.departments.update({
      where: { id },
      data: updateData,
    });
  },

  /**
   * Soft delete a department
   */
  async delete(id: string) {
    await redis.del('qms:dept:tree');
    await prisma.departments.update({
      where: { id },
      data: {
        isDeleted: true,
        updatedAt: new Date(),
      },
    });
  },
};
