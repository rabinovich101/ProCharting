export interface WorkerMessage<T = unknown> {
  readonly id: string;
  readonly type: string;
  readonly data: T;
  readonly transfer?: Transferable[];
}

export interface WorkerResponse<T = unknown> {
  readonly id: string;
  readonly type: 'success' | 'error';
  readonly data: T;
  readonly error?: Error;
}

type WorkerSourceFunction = typeof Function.prototype;

interface PendingTask {
  id: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class WorkerPool {
  private readonly workers = new Map<Worker, PendingTask | null>();
  private readonly queue: Array<{ message: WorkerMessage; task: PendingTask }> = [];
  private nextId = 0;

  constructor(workerFactory: () => Worker, size: number = navigator.hardwareConcurrency || 4) {
    if (!Number.isInteger(size) || size < 1) throw new RangeError('Worker pool size must be positive');
    try {
      for (let i = 0; i < size; i++) {
        const worker = workerFactory();
        this.workers.set(worker, null);
        worker.addEventListener('message', this.handleMessage);
        worker.addEventListener('error', this.handleError);
        worker.addEventListener('messageerror', this.handleError);
      }
    } catch (error) {
      this.terminate();
      throw error;
    }
  }

  execute<T, R>(type: string, data: T, transfer?: Transferable[]): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      if (!this.workers.size) {
        reject(new Error('Worker pool terminated'));
        return;
      }
      const id = String(this.nextId++);
      this.queue.push({
        message: { id, type, data, transfer },
        task: { id, resolve: resolve as (value: unknown) => void, reject },
      });
      this.dispatch();
    });
  }

  private dispatch(): void {
    for (const [worker, busy] of this.workers) {
      if (busy) continue;
      while (this.queue.length) {
        const next = this.queue.shift();
        if (!next) return;
        const { message, task } = next;
        this.workers.set(worker, task);
        try {
          worker.postMessage(message, message.transfer ?? []);
          break;
        } catch (error) {
          this.workers.set(worker, null);
          task.reject(error instanceof Error ? error : new Error(String(error)));
        }
      }
      if (!this.queue.length) return;
    }
  }

  private readonly handleMessage = (event: MessageEvent<WorkerResponse>): void => {
    const worker = event.currentTarget as Worker;
    const task = this.workers.get(worker);
    if (!task || event.data?.id !== task.id) return;

    this.workers.set(worker, null);
    if (event.data.type === 'success') task.resolve(event.data.data);
    else task.reject(event.data.error ?? new Error('Worker error'));
    this.dispatch();
  };

  private readonly handleError = (event: Event): void => {
    const error = new Error('message' in event ? String(event.message) : 'Worker message error');
    this.removeWorker(event.currentTarget as Worker, error);
    if (!this.workers.size) this.terminate();
  };

  private removeWorker(worker: Worker, error: Error): void {
    this.workers.get(worker)?.reject(error);
    this.workers.delete(worker);
    worker.removeEventListener('message', this.handleMessage);
    worker.removeEventListener('error', this.handleError);
    worker.removeEventListener('messageerror', this.handleError);
    worker.terminate();
  }

  terminate(): void {
    const error = new Error('Worker pool terminated');
    for (const worker of this.workers.keys()) this.removeWorker(worker, error);
    for (const { task } of this.queue) task.reject(error);
    this.queue.length = 0;
  }
}

export function createWorkerFromFunction(fn: WorkerSourceFunction): Worker {
  const blob = new Blob([`
    self.addEventListener('message', async (event) => {
      const { id, type, data } = event.data;
      try {
        const result = await (${fn.toString()})(type, data);
        self.postMessage({ id, type: 'success', data: result });
      } catch (error) {
        self.postMessage({ id, type: 'error', error });
      }
    });
  `], { type: 'application/javascript' });
  
  const url = URL.createObjectURL(blob);
  try {
    return new Worker(url, { type: 'module' });
  } finally {
    URL.revokeObjectURL(url);
  }
}
