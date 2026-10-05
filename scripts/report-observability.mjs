/** Closed workflow metadata only: no job logs, actor names, branch names, or event payloads. */
export async function reportWorkflowOutcome(environment = process.env, fetcher = fetch) {
  const endpoint = environment.PROCHARTS_TELEMETRY_URL;
  const token = environment.PROCHARTS_TELEMETRY_TOKEN;
  if (!endpoint || !token) return 'unconfigured';
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('Telemetry requires a plain HTTPS endpoint.');
  const conclusion = environment.WORKFLOW_CONCLUSION;
  const outcome =
    conclusion === 'success'
      ? 'success'
      : conclusion === 'cancelled'
        ? 'cancelled'
        : conclusion === 'skipped'
          ? 'skipped'
          : 'failure';
  const workflows = {
    CI: 'ci',
    'Deploy VM': 'deploy-vm',
    'Deploy Kubernetes': 'deploy-kubernetes',
    'Publish Kubernetes Images': 'publish-images',
    'Maintain Daily Market Data': 'market-data',
    'Scanner availability': 'scanner-availability',
    'CI runner': 'ci-runner',
  };
  const workflow = workflows[environment.WORKFLOW_NAME];
  const metadata = {
    ...(workflow ? { workflow } : {}),
    ...(/^\d{1,20}$/u.test(environment.WORKFLOW_RUN_ID || '')
      ? { runId: environment.WORKFLOW_RUN_ID }
      : {}),
    ...(/^[a-f0-9]{40}$/u.test(environment.WORKFLOW_SHA || '')
      ? { revision: environment.WORKFLOW_SHA }
      : {}),
  };
  const response = await fetcher(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      source: 'ci',
      event:
        environment.WORKFLOW_KIND === 'deployment' ? 'deployment_completed' : 'workflow_completed',
      outcome,
      ...metadata,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`Telemetry ingestion returned HTTP ${response.status}.`);
  return 'reported';
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  reportWorkflowOutcome()
    .then((state) => console.log(`Observability: ${state}`))
    .catch(() => {
      console.error(
        'Observability delivery failed. Check endpoint and ingest-token configuration.',
      );
      process.exitCode = 1;
    });
}
