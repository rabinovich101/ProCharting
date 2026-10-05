/** Delivery is bounded to two attempts and one second per collection; failed/pending events retry. */
export async function deliverAlerts(
  incidents,
  previousDeliveries = {},
  { webhook, token, fetchImpl = fetch } = {},
) {
  const episodeIds = new Set(
    incidents.map((incident) => incident.id ?? `${incident.checkId}:${incident.firstFailedAt}`),
  );
  const alertDeliveries = Object.fromEntries(
    Object.entries(previousDeliveries).filter(([id]) => episodeIds.has(id)),
  );
  const unconfigured = {
    status: 'unconfigured',
    detail: 'Alert delivery is not configured. Incidents remain visible in the dashboard.',
  };
  if (!webhook) return { alerts: unconfigured, alertDeliveries };
  let url;
  try {
    url = new URL(webhook);
  } catch {
    url = null;
  }
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !token ||
    token.length < 32
  )
    return {
      alerts: {
        status: 'degraded',
        detail:
          'Alert delivery requires an HTTPS URL and a separate token of at least 32 characters.',
      },
      alertDeliveries,
    };
  const pending = incidents.filter((incident) => {
    const key = incident.id ?? `${incident.checkId}:${incident.firstFailedAt}`;
    const fingerprint = `${incident.status}:${incident.openedAt ?? incident.firstFailedAt}`;
    return ['open', 'resolved'].includes(incident.status) && alertDeliveries[key] !== fingerprint;
  });
  let failed = false;
  let sent = 0;
  const deadline = Date.now() + 1000;
  for (const incident of pending.slice(0, 2)) {
    try {
      const remaining = Math.max(1, Math.min(500, deadline - Date.now()));
      const response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(remaining),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ event: 'health_incident', incident }),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error('Delivery failed');
      const key = incident.id ?? `${incident.checkId}:${incident.firstFailedAt}`;
      alertDeliveries[key] = `${incident.status}:${incident.openedAt ?? incident.firstFailedAt}`;
      sent += 1;
    } catch {
      failed = true;
      break;
    }
  }
  const remaining = pending.length - sent;
  return {
    alerts: remaining
      ? {
          status: 'degraded',
          detail: `${remaining} incident notification(s) pending${failed ? ' after a delivery failure' : ''}; delivery retries on the next collection.`,
        }
      : {
          status: 'healthy',
          detail:
            'Authenticated webhook delivery is configured; all current incident transitions are delivered.',
        },
    alertDeliveries,
  };
}
