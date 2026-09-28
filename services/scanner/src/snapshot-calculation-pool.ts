import { Worker } from 'node:worker_threads';
import type { SeriesMetrics } from './metrics.ts';
import type { SnapshotCalculation, SnapshotCalculationResponse } from './snapshot-calculation.ts';

interface CalculationJob {
  request: SnapshotCalculation;
  resolve: (metrics: SeriesMetrics | null) => void;
  reject: (error: Error) => void;
}

interface CalculationWorker {
  worker: Worker;
  job?: CalculationJob;
  retired: boolean;
}

/**
 * The parent's Node flags without `--input-type`, or undefined when there is none to drop.
 *
 * A worker inherits the parent's flags, and Node refuses to start a worker from a file under
 * `--input-type`, so a pool loaded from `node --input-type=module -e` (the image build's smoke
 * check) would fail every job. The filtered list is passed only in that case: Node validates an
 * explicit `execArgv` and rejects V8 and per-process flags such as `--max-old-space-size`, which
 * it accepts when a worker inherits them.
 */
const workerExecArgv = (): string[] | undefined => {
  const args: string[] = [];
  for (let index = 0; index < process.execArgv.length; index += 1) {
    const arg = process.execArgv[index];
    if (arg === '--input-type') {
      index += 1;
      continue;
    }
    if (!arg.startsWith('--input-type=')) args.push(arg);
  }
  return args.length === process.execArgv.length ? undefined : args;
};

/**
 * A bounded pool of worker threads running `calculateSnapshotMetrics`. Callers keep candle reads
 * and snapshot writes on the main thread.
 *
 * - Threads are started on demand, up to `size`, and a crashed thread is replaced on the next job.
 * - `capacity` bounds running plus queued jobs; a job beyond it is rejected, not queued.
 * - A failed calculation or thread rejects only its own job.
 * - `close()` rejects queued jobs and terminates running threads instead of waiting for them.
 */
export class SnapshotCalculationPool {
  private readonly workers = new Set<CalculationWorker>();
  private readonly pending: CalculationJob[] = [];
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private readonly size: number;
  private readonly capacity: number;
  private readonly workerUrl: URL;

  constructor(size: number, capacity: number, workerUrl?: URL) {
    this.size = Math.max(1, Math.floor(size));
    this.capacity = Math.max(this.size, Math.floor(capacity));
    // Under `--experimental-strip-types` this module runs as .ts; tsc emits .js beside it.
    this.workerUrl =
      workerUrl ??
      new URL(
        import.meta.url.endsWith('.ts')
          ? './snapshot-calculation-worker.ts'
          : './snapshot-calculation-worker.js',
        import.meta.url,
      );
  }

  calculate(request: SnapshotCalculation): Promise<SeriesMetrics | null> {
    if (this.closed) return Promise.reject(new Error('Snapshot calculation pool is stopped.'));
    const active = [...this.workers].filter((entry) => entry.job !== undefined).length;
    if (active + this.pending.length >= this.capacity) {
      return Promise.reject(new Error('Snapshot calculation pool is full.'));
    }
    return new Promise((resolve, reject) => {
      this.pending.push({ request, resolve, reject });
      this.dispatch();
    });
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    const error = new Error('Snapshot calculation pool is stopped.');
    for (const job of this.pending.splice(0)) job.reject(error);
    const terminations = [...this.workers].map((entry) => {
      entry.retired = true;
      entry.job?.reject(error);
      entry.job = undefined;
      return entry.worker.terminate();
    });
    this.workers.clear();
    this.closePromise = Promise.allSettled(terminations).then(() => undefined);
    return this.closePromise;
  }

  private dispatch(): void {
    while (!this.closed && this.pending.length > 0) {
      let entry = [...this.workers].find((candidate) => candidate.job === undefined);
      if (!entry) {
        if (this.workers.size >= this.size) return;
        try {
          entry = this.createWorker();
        } catch (error) {
          this.pending.shift()?.reject(error instanceof Error ? error : new Error(String(error)));
          continue;
        }
      }
      const job = this.pending.shift();
      if (!job) return;
      entry.job = job;
      try {
        entry.worker.postMessage(job.request);
      } catch (error) {
        this.retireWorker(entry, error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private createWorker(): CalculationWorker {
    const execArgv = workerExecArgv();
    const entry: CalculationWorker = {
      worker: new Worker(this.workerUrl, execArgv ? { execArgv } : {}),
      retired: false,
    };
    this.workers.add(entry);
    entry.worker.on('message', (response: SnapshotCalculationResponse) => {
      if (entry.retired || !entry.job) return;
      const job = entry.job;
      entry.job = undefined;
      if ('error' in response) job.reject(new Error(response.error));
      else job.resolve(response.metrics);
      this.dispatch();
    });
    entry.worker.on('error', (error) => this.retireWorker(entry, error));
    entry.worker.on('exit', (code) => {
      this.retireWorker(entry, new Error(`Snapshot calculation worker exited with code ${code}.`));
    });
    return entry;
  }

  private retireWorker(entry: CalculationWorker, error: Error): void {
    if (entry.retired) return;
    entry.retired = true;
    this.workers.delete(entry);
    entry.job?.reject(error);
    entry.job = undefined;
    void entry.worker.terminate().catch(() => {});
    this.dispatch();
  }
}
