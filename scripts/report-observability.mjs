// A deploy swaps the collector, and the app answers 503 until the new one activates. The
// delays cover that handoff and brief edge errors, not a VM reboot, and keep the worst case
// (4 attempts of 10 s each, plus 35 s of waiting) inside the job's two-minute limit.
const RETRY_DELAYS_MS = [5_000, 10_000, 20_000];
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Closed workflow metadata only: no job logs, actor names, branch names, or event payloads. */
export async function reportWorkflowOutcome(
  environment = process.env,
  fetcher = fetch,
  { wait = sleep, log = console.warn } = {},
) {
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
  const body = JSON.stringify({
    source: 'ci',
    event:
      environment.WORKFLOW_KIND === 'deployment' ? 'deployment_completed' : 'workflow_completed',
    outcome,
    ...metadata,
  });
  let failure = '';
  for (const delay of [0, ...RETRY_DELAYS_MS]) {
    if (delay) {
      log(`${failure} Retrying in ${delay / 1_000} s.`);
      await wait(delay);
    }
    let response;
    try {
      response = await fetcher(url, {
        method: 'POST',
        // A redirect returns as a 3xx and fails below as configuration; the token never follows it.
        redirect: 'manual',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body,
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      // Without a cause, fetch could not build the request (a malformed token). Its message can
      // hold the header value, so only fixed text is printed.
      if (error?.name === 'TypeError' && !error.cause)
        throw new Error(
          'Telemetry request could not be built. Check endpoint and ingest-token configuration.',
        );
      const cause = error?.cause?.code ?? error?.cause?.message ?? error?.name ?? 'Error';
      failure = `Telemetry request failed (${cause}).`;
      continue;
    }
    // A 5xx body that broke mid-stream must not skip the retry.
    await response.body?.cancel().catch(() => {});
    if (response.ok) return 'reported';
    failure = `Telemetry ingestion returned HTTP ${response.status}.`;
    // Retrying a 4xx cannot help: it is configuration, or a 429 asking for a 60 s pause.
    if (response.status < 500)
      throw new Error(
        response.status === 429
          ? failure
          : `${failure} Check endpoint and ingest-token configuration.`,
      );
  }
  throw new Error(`${failure} Gave up after ${RETRY_DELAYS_MS.length + 1} attempts.`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  reportWorkflowOutcome()
    .then((state) => console.log(`Observability: ${state}`))
    .catch((error) => {
      console.error(`Observability delivery failed. ${error.message}`);
      process.exitCode = 1;
    });
}
