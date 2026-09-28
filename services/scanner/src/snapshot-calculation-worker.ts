// Worker-thread entry for `SnapshotCalculationPool`: one request in, one response out, in order.
import { parentPort } from 'node:worker_threads';
import { calculateSnapshotMetrics, type SnapshotCalculation } from './snapshot-calculation.ts';

if (!parentPort) throw new Error('Snapshot calculation requires a worker thread.');
const port = parentPort;
port.on('message', (request: SnapshotCalculation) => {
  try {
    port.postMessage({ metrics: calculateSnapshotMetrics(request) });
  } catch (error) {
    port.postMessage({
      error: error instanceof Error ? error.message : 'Snapshot calculation failed.',
    });
  }
});
