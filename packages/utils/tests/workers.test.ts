import { describe, expect, it, vi } from 'vitest';
import { WorkerPool, type WorkerMessage } from '../src/workers.js';

class TestWorker extends EventTarget {
  postMessage = vi.fn((_message: WorkerMessage) => {});
  terminate = vi.fn();

  answer(id: string, data: number) {
    this.dispatchEvent(new MessageEvent('message', { data: { id, type: 'success', data } }));
  }
}

function createPool() {
  const worker = new TestWorker();
  return { worker, pool: new WorkerPool(() => worker as unknown as Worker, 1) };
}

describe('WorkerPool', () => {
  it('rejects active, waiting and future jobs when terminated', async () => {
    const { worker, pool } = createPool();
    const first = pool.execute('job', 1);
    const second = pool.execute('job', 2);
    pool.terminate();
    worker.answer('0', 1);
    pool.terminate();
    await expect(first).rejects.toThrow('terminated');
    await expect(second).rejects.toThrow('terminated');
    await expect(pool.execute('job', 3)).rejects.toThrow('terminated');
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('rejects a failed post and continues queued jobs in order', async () => {
    const { worker, pool } = createPool();
    const first = pool.execute('job', 1);
    const invalid = pool.execute('job', 2);
    const last = pool.execute('job', 3);
    worker.postMessage.mockImplementationOnce(() => { throw new Error('cannot clone'); });
    worker.answer('0', 10);
    worker.answer('0', 10);
    worker.answer('2', 30);
    await expect(first).resolves.toBe(10);
    await expect(invalid).rejects.toThrow('cannot clone');
    await expect(last).resolves.toBe(30);
    expect(worker.postMessage.mock.calls.map(([message]) => message.data)).toEqual([1, 2, 3]);
    pool.terminate();
  });

  it('settles waiting jobs when the last worker fails', async () => {
    const { worker, pool } = createPool();
    const active = pool.execute('job', 1);
    const queued = pool.execute('job', 2);
    worker.dispatchEvent(new Event('error'));
    await expect(active).rejects.toThrow();
    await expect(queued).rejects.toThrow('terminated');
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
});
