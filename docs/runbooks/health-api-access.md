# Health API and MCP access

Open [Admin Health](https://procharts.thefiscalwire.com/admin/health), sign in, and
choose **API tokens**. Enter a name such as `Codex diagnostics`, choose an expiration,
and select **Generate token**. Copy the secret before dismissing it; it cannot be shown
again. The token list lets you inspect last use and revoke access.

## Environment configuration

The generated `.env` snippet contains:

```dotenv
PROCHARTS_HEALTH_URL=https://procharts.thefiscalwire.com/api/observability
PROCHARTS_HEALTH_TOKEN=replace-with-your-generated-token
```

Keep the file local and load its variables into the process that makes requests.
Saving a `.env` file alone does not configure an MCP client or export shell variables.
When asking an agent to inspect the project, point it to these variables; the agent
should use the token as a request header without printing the secret.

With the variables exported, read a snapshot:

```sh
curl --fail-with-body --silent --show-error \
  --header "Authorization: Bearer $PROCHARTS_HEALTH_TOKEN" \
  "$PROCHARTS_HEALTH_URL"
```

Filter logs with URL parameters. For example, recent scanner errors:

```sh
curl --fail-with-body --silent --show-error --get \
  --header "Authorization: Bearer $PROCHARTS_HEALTH_TOKEN" \
  --data-urlencode 'service=scanner' \
  --data-urlencode 'level=error' \
  --data-urlencode 'since=60' \
  "$PROCHARTS_HEALTH_URL"
```

`service` is an ID from the snapshot. `level` accepts `all`, `debug`, `info`, `warn`,
`error`, or `unknown`; `since` accepts `15`, `60`, `360`, or `1440` minutes. Optional
`query` searches up to 200 characters of text. The response contains `checkedAt`,
`services`, and `logs` with entries, source availability, limits, truncation and retention.

## MCP connection

Use the Streamable HTTP URL
`https://procharts.thefiscalwire.com/api/observability/mcp` with the same bearer token.
For Codex, put this server entry in your MCP configuration and make the token available
in the Codex process environment:

```toml
[mcp_servers.procharts_health]
url = "https://procharts.thefiscalwire.com/api/observability/mcp"
bearer_token_env_var = "PROCHARTS_HEALTH_TOKEN"
```

This uses the environment-backed bearer option documented in the
[official Codex MCP configuration guide](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).

Clients that accept HTTP headers can use
`Authorization: Bearer <your-generated-token>`. This endpoint does not use an OAuth flow.
It offers two tools:

- `get_health_status`: service states, check time, source availability and retention.
- `get_health_logs`: retained logs, with the same service, severity, time and text filters.

Initialization and tool discovery also require the token. The endpoint is stateless,
accepts JSON-RPC POST requests, and needs no session ID. Set the normal MCP Accept header
to `application/json, text/event-stream`; responses use JSON. A long-lived GET event stream
is not offered. The public market-data MCP endpoint is separate.

## Limits and recovery

Tokens grant read access to the health collector's service inventory and retained,
redacted runtime logs. They cannot manage tokens, change services, execute SQL, or access
account data. They do not expose browser console logs, native device logs, GitHub Actions
logs, or records already removed by log rotation.

HTTP 401 means the token is missing, invalid, expired or revoked. HTTP 429 means the
request limit was reached; honor `Retry-After`. HTTP 503 means token verification or
request protection is unavailable. A successful snapshot can still show unavailable or
unconfigured log sources; inspect these fields before treating an empty log list as healthy.

To rotate access, generate a replacement, update the consuming environment, verify a
read, then revoke the old token. Revocation is checked on every new request. A request
that was already authorized may finish. The database migration must be deployed before
token generation works; the application reports storage unavailable if it is missing.
