import type { Prisma } from '@prisma/client';

import {
  quality_loss_index_job_status,
  quality_loss_index_source,
} from '@prisma/client';
import prisma from '~/utils/prisma';

export type QualityLossIndexSource = keyof typeof quality_loss_index_source;

export interface SystemDerivedWriteContext {
  actor: 'SYSTEM' | 'USER';
  authorizationEvidence: string;
  retryMetadata: { attempt?: number; idempotencyKey?: string };
  source: { id: string; model: string };
  traceId: string;
}

export interface QualityLossIndexQueueClient {
  quality_loss_index_jobs: Pick<
    Prisma.TransactionClient['quality_loss_index_jobs'],
    'createMany'
  >;
}

export interface QualityLossIndexJobKey {
  source: QualityLossIndexSource;
  sourcePk: string;
  sourceContext?: SystemDerivedWriteContext;
}

export interface ClaimedQualityLossIndexJob extends QualityLossIndexJobKey {
  attempts: number;
  jobCount: number;
}

interface ClaimOptions {
  leaseMs?: number;
  limit?: number;
  now?: Date;
  workerId: string;
}

const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_LEASE_MS = 5 * 60 * 1000;
const BASE_RETRY_DELAY_MS = 5000;
const MAX_RETRY_DELAY_MS = 300_000;

function normalizedKeys(values: QualityLossIndexJobKey[]) {
  const unique = new Map<string, QualityLossIndexJobKey>();
  for (const value of values) {
    const sourcePk = String(value.sourcePk || '').trim();
    if (!sourcePk) continue;
    const sourceContext = value.sourceContext ?? {
      actor: 'SYSTEM' as const,
      authorizationEvidence: 'queue-entry-source-key',
      retryMetadata: {},
      source: { id: sourcePk, model: value.source },
      traceId: `${value.source}:${sourcePk}`,
    };
    if (sourceContext.source.id !== sourcePk) continue;
    unique.set(`${value.source}:${sourcePk}`, {
      ...value,
      sourceContext,
      sourcePk,
    });
  }
  return [...unique.values()];
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function retryDelay(attempts: number) {
  return Math.min(
    BASE_RETRY_DELAY_MS * 2 ** Math.max(0, attempts - 1),
    MAX_RETRY_DELAY_MS,
  );
}

function eligibleWhere(now: Date): Prisma.quality_loss_index_jobsWhereInput {
  return {
    OR: [
      {
        availableAt: { lte: now },
        status: {
          in: [
            quality_loss_index_job_status.PENDING,
            quality_loss_index_job_status.FAILED,
          ],
        },
      },
      {
        leaseUntil: { lte: now },
        status: quality_loss_index_job_status.PROCESSING,
      },
    ],
  };
}

function buildClaimedJob(
  source: QualityLossIndexSource,
  sourcePk: string,
  attempts: number,
  jobCount: number,
): ClaimedQualityLossIndexJob {
  return {
    attempts,
    jobCount,
    source,
    sourceContext: {
      actor: 'SYSTEM',
      authorizationEvidence: 'queue-job-claim',
      retryMetadata: { attempt: attempts },
      source: { id: sourcePk, model: source },
      traceId: `${source}:${sourcePk}`,
    },
    sourcePk,
  };
}

async function claimSourceGroup(params: {
  candidates: Array<{
    attempts: number;
    source: QualityLossIndexSource;
    sourcePk: string;
  }>;
  leaseUntil: Date;
  now: Date;
  source: QualityLossIndexSource;
  workerId: string;
}): Promise<ClaimedQualityLossIndexJob[]> {
  const { candidates, leaseUntil, now, source, workerId } = params;
  const sourcePks = candidates.map((candidate) => candidate.sourcePk);
  const result = await prisma.quality_loss_index_jobs.updateMany({
    where: {
      ...eligibleWhere(now),
      source,
      sourcePk: { in: sourcePks },
    },
    data: {
      attempts: { increment: 1 },
      leaseOwner: workerId,
      leaseUntil,
      status: quality_loss_index_job_status.PROCESSING,
    },
  });
  if (result.count === 0) return [];
  if (candidates.length === 1) {
    return [
      buildClaimedJob(
        source,
        candidates[0].sourcePk,
        candidates[0].attempts + 1,
        result.count,
      ),
    ];
  }

  const ownedRows = await prisma.quality_loss_index_jobs.findMany({
    where: {
      leaseOwner: workerId,
      source,
      sourcePk: { in: sourcePks },
      status: quality_loss_index_job_status.PROCESSING,
    },
    select: { attempts: true, sourcePk: true },
  });
  const byPk = new Map<string, { attempts: number; jobCount: number }>();
  for (const row of ownedRows) {
    const existing = byPk.get(row.sourcePk);
    if (existing) {
      existing.jobCount += 1;
      existing.attempts = Math.max(existing.attempts, row.attempts);
    } else {
      byPk.set(row.sourcePk, { attempts: row.attempts, jobCount: 1 });
    }
  }
  const claimed: ClaimedQualityLossIndexJob[] = [];
  for (const candidate of candidates) {
    const stats = byPk.get(candidate.sourcePk);
    if (stats) {
      claimed.push(
        buildClaimedJob(
          source,
          candidate.sourcePk,
          stats.attempts,
          stats.jobCount,
        ),
      );
    }
  }
  return claimed;
}

export const QualityLossIndexQueue = {
  async enqueue(
    client: QualityLossIndexQueueClient,
    keys: QualityLossIndexJobKey[],
    reason: string,
  ) {
    const entries = normalizedKeys(keys);
    if (entries.length === 0) return { enqueued: 0 };
    const result = await client.quality_loss_index_jobs.createMany({
      data: entries.map((entry) => ({
        reason,
        source: quality_loss_index_source[entry.source],
        sourcePk: entry.sourcePk,
      })),
    });
    return { enqueued: result.count };
  },

  async claim(options: ClaimOptions): Promise<ClaimedQualityLossIndexJob[]> {
    const now = options.now ?? new Date();
    const leaseUntil = new Date(
      now.getTime() + (options.leaseMs ?? DEFAULT_LEASE_MS),
    );
    const candidates = await prisma.quality_loss_index_jobs.findMany({
      distinct: ['source', 'sourcePk'],
      where: eligibleWhere(now),
      orderBy: [{ availableAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      take: options.limit ?? DEFAULT_BATCH_SIZE,
      select: { attempts: true, source: true, sourcePk: true },
    });
    if (candidates.length === 0) return [];

    const bySource = new Map<
      QualityLossIndexSource,
      Array<{
        attempts: number;
        source: QualityLossIndexSource;
        sourcePk: string;
      }>
    >();
    for (const candidate of candidates) {
      const list = bySource.get(candidate.source) ?? [];
      list.push(candidate);
      bySource.set(candidate.source, list);
    }

    const claimed: ClaimedQualityLossIndexJob[] = [];
    for (const [source, group] of bySource) {
      const groupClaimed = await claimSourceGroup({
        candidates: group,
        leaseUntil,
        now,
        source,
        workerId: options.workerId,
      });
      claimed.push(...groupClaimed);
    }
    return claimed;
  },

  async complete(jobs: QualityLossIndexJobKey[], workerId: string) {
    const bySource = new Map<QualityLossIndexSource, string[]>();
    for (const job of normalizedKeys(jobs)) {
      const pks = bySource.get(job.source) ?? [];
      pks.push(job.sourcePk);
      bySource.set(job.source, pks);
    }

    let completed = 0;
    const completedAt = new Date();
    for (const [source, sourcePks] of bySource) {
      const result = await prisma.quality_loss_index_jobs.updateMany({
        where: {
          leaseOwner: workerId,
          source,
          sourcePk: { in: sourcePks },
          status: quality_loss_index_job_status.PROCESSING,
        },
        data: {
          completedAt,
          lastError: null,
          leaseOwner: null,
          leaseUntil: null,
          status: quality_loss_index_job_status.COMPLETED,
        },
      });
      completed += result.count;
    }
    return { completed };
  },

  async fail(
    jobs: ClaimedQualityLossIndexJob[],
    workerId: string,
    error: unknown,
    now = new Date(),
  ) {
    let failed = 0;
    for (const job of jobs) {
      const result = await prisma.quality_loss_index_jobs.updateMany({
        where: {
          leaseOwner: workerId,
          source: job.source,
          sourcePk: job.sourcePk,
          status: quality_loss_index_job_status.PROCESSING,
        },
        data: {
          availableAt: new Date(now.getTime() + retryDelay(job.attempts)),
          lastError: errorMessage(error),
          leaseOwner: null,
          leaseUntil: null,
          status: quality_loss_index_job_status.FAILED,
        },
      });
      failed += result.count;
    }
    return { failed };
  },
};
