import { deliverAlerts } from './alerts.mjs';
import { hostname } from 'node:os';
import { createObservabilityServer } from './server.mjs';
import { createArchive } from './archive.mjs';
import { updateIncidents } from './diagnostics.mjs';

const archive = await createArchive({
  directory: process.env.OBSERVABILITY_ARCHIVE_PATH || '/var/lib/procharts-observability',
  readOnly: process.env.OBSERVABILITY_PASSIVE === 'true',
});
const passive =
  process.env.OBSERVABILITY_PASSIVE === 'true' && archive.getState().activeInstance !== hostname();
if (!passive) await archive.activate();
const server = createObservabilityServer({
  token: process.env.OBSERVABILITY_TOKEN,
  archive,
  background: true,
  passive,
  async onActivate() {
    await archive.activate();
    await archive.append([], { activeInstance: hostname() });
  },
  async onSnapshot(snapshot, previous) {
    const priorChecks = previous.latestSnapshot?.checks ?? [];
    const newSamples = (snapshot.checks ?? []).some(
      (check) =>
        !priorChecks.some((prior) => prior.id === check.id && prior.checkedAt === check.checkedAt),
    );
    const incidents = newSamples
      ? updateIncidents(previous.incidents ?? [], snapshot.checks ?? [], snapshot.checkedAt)
      : (previous.incidents ?? []);
    const delivery = await deliverAlerts(incidents, previous.latestSnapshot?.alertDeliveries, {
      webhook: process.env.OBSERVABILITY_ALERT_WEBHOOK_URL,
      token: process.env.OBSERVABILITY_ALERT_WEBHOOK_TOKEN,
    });
    return { incidents, ...delivery };
  },
});
server.listen(8096, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    server.close();
    server.closeAllConnections();
  });
