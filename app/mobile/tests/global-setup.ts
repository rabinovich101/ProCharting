import type { FullConfig } from '@playwright/test';

/**
 * Build the Metro web bundle once, before any test starts.
 *
 * `webServer.url` is satisfied by index.html, which Metro serves without compiling
 * anything, so the first test to call `goto('/')` absorbed the whole cold build --
 * measured at ~5s for a 3.4 MB bundle, exactly the default expect timeout. That is
 * green on a warm dev machine and flaky anywhere slower; whichever tests happened to
 * start first failed, which is why the set changed run to run.
 *
 * The bundle URL is read out of index.html rather than written down here: its query
 * string is an Expo implementation detail, and a stale copy would warm nothing while
 * still passing.
 */
export default async function warmMetroBundle(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error('Expected a baseURL to warm the Metro bundle against.');

  const document = await (await fetch(baseURL)).text();
  const source = /<script[^>]+src="([^"]*\.bundle[^"]*)"/.exec(document)?.[1];
  if (!source)
    throw new Error(`No Metro bundle script in ${baseURL}; Expo's web template has changed.`);

  const bundle = await fetch(new URL(source, baseURL), { signal: AbortSignal.timeout(180_000) });
  if (!bundle.ok) throw new Error(`Metro answered ${bundle.status} building ${source}.`);
  await bundle.arrayBuffer();
}
