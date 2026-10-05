import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createArchive } from '../../src/archive.mjs';
import { SERVICE_DEFINITIONS } from '../../src/sources.mjs';

const directory = await mkdtemp(join(tmpdir(), 'procharts-archive-capacity-'));
const started = Date.now();
let archive = await createArchive({ directory });
try {
  for (let batch = 0; batch < 4; batch += 1) {
    const entries = SERVICE_DEFINITIONS.flatMap((service) =>
      Array.from({ length: 300 }, (_, index) => ({
        id: `${batch}-${service.id}-${index}`,
        service: service.id,
        timestamp: new Date(Date.now() - index).toISOString(),
        instance: 'capacity-fixture',
        level: index % 20 === 0 ? 'error' : 'info',
        message: `fixture-${batch}-${index} ${'x'.repeat(3990)}`,
        context: { operation: 'synthetic-capacity' },
      })),
    );
    await archive.append(entries, { lastCollectedAt: new Date().toISOString() });
  }
  const metadata = archive.metadata();
  archive = null;
  archive = await createArchive({ directory });
  for (let viewer = 0; viewer < 16; viewer += 1)
    JSON.stringify(
      archive.query({ service: '', level: 'all', query: 'fixture', since: 1440 }, 500),
    );
  const restored = archive.metadata();
  console.log(
    JSON.stringify({
      elapsedMs: Date.now() - started,
      archiveBytes: (await stat(join(directory, 'archive.json'))).size,
      serviceCount: SERVICE_DEFINITIONS.length,
      retainedEntries: metadata.entryCount,
      restoredEntries: restored.entryCount,
      trimmed: metadata.trimmed,
      peakRssMiB: process.resourceUsage().maxRSS / 1024,
    }),
  );
} finally {
  await rm(directory, { recursive: true, force: true });
}
