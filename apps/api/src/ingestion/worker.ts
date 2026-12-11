import { EventEmitter } from 'node:events';
import { prisma } from '../db/prisma.js';
import { logger } from '../lib/logger.js';
import { runJob } from './pipeline.js';

const MAX_ATTEMPTS = 3;
const POLL_MS = 2000;

const signal = new EventEmitter();

/** Nudge the worker that a new job exists (so it doesn't wait for the poll). */
export function notifyNewJob(): void {
  signal.emit('job');
}

/**
 * Claim and process one job, if any. Returns true if a job was handled.
 * claim_job() is a SECURITY DEFINER function (runs across all users before we
 * know whose job it is); the actual work then runs per-user inside runJob.
 */
export async function processNextJob(): Promise<boolean> {
  const rows = await prisma.$queryRaw<{ job_id: bigint; user_id: string; version_id: string }[]>`
    SELECT * FROM claim_job()
  `;
  const job = rows[0];
  if (!job) return false;

  try {
    await runJob({ userId: job.user_id, versionId: job.version_id });
    await prisma.$executeRaw`UPDATE jobs SET status = 'done' WHERE id = ${job.job_id}`;
  } catch (err) {
    logger.error({ jobId: String(job.job_id), err: String(err) }, 'ingestion job failed');
    // Retry a few times (lease expiry re-queues), then give up and fail the version.
    const updated = await prisma.$queryRaw<{ attempts: number }[]>`
      UPDATE jobs
         SET status = CASE WHEN attempts >= ${MAX_ATTEMPTS} THEN 'failed'::job_status ELSE 'pending'::job_status END,
             locked_until = now() + interval '30 seconds',
             last_error = ${String(err).slice(0, 500)}
       WHERE id = ${job.job_id}
       RETURNING attempts
    `;
    if ((updated[0]?.attempts ?? MAX_ATTEMPTS) >= MAX_ATTEMPTS) {
      await prisma.$executeRaw`
        UPDATE document_versions
           SET status = 'failed', error = 'Processing failed. Please try again.'
         WHERE id = ${job.version_id}::uuid AND status NOT IN ('ready','superseded')
      `;
    }
  }
  return true;
}

let stopped = false;
let loopTimer: NodeJS.Timeout | undefined;

/** Start the in-process worker: drains the queue, then polls / reacts to nudges. */
export function startWorker(): void {
  stopped = false;
  let draining = false;

  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      // Process everything currently queued, one at a time (free-tier friendly).
      while (!stopped && (await processNextJob())) {
        /* keep going */
      }
    } catch (err) {
      logger.error({ err: String(err) }, 'worker drain error');
    } finally {
      draining = false;
    }
  };

  signal.on('job', () => void drain());
  loopTimer = setInterval(() => void drain(), POLL_MS);
  logger.info('ingestion worker started');
  void drain();
}

export function stopWorker(): void {
  stopped = true;
  if (loopTimer) clearInterval(loopTimer);
  signal.removeAllListeners();
}
