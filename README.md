# ProCharting

High-performance financial charting for browser applications. ProCharting
provides a live market-chart application with candlesticks, indicators,
crosshair inspection, zooming, panning, saved-layout account boundaries, and
renderer support across WebGPU, WebGL2, and Canvas 2D paths.

The public hosted app is available at:

https://procharts.thefiscalwire.com

This repository documents Docker-based evaluation and self-hosting only.

## Licensing Notice

ProCharting is proprietary software and is not free to use. Cloning this
repository, building the Docker image, viewing the source, hosting the app,
embedding it, or using it inside another product or service does not grant
usage rights. Production use, commercial use, redistribution, SaaS use, hosted
use, and iframe embedding require prior written permission and a valid paid
license from Oleg Rabinovich.

## Features

- Live market chart app served by Docker or the hosted deployment.
- Candlestick, line, bar, and volume chart modes.
- Renderer selection across WebGPU, WebGL2, and Canvas 2D fallback paths.
- Mouse wheel zoom, drag pan, Y-axis scaling, crosshair events, and resize
  handling.
- Indicator and layout UI for chart exploration.
- Optional Supabase-backed account boundary when public Supabase environment
  variables are provided.

## Run With Docker

Requirements:

- Docker Engine or Docker Desktop with Docker Compose v2.

Start the chart app:

```bash
docker compose up --build
```

Open:

```text
http://localhost:3000
```

Stop the app:

```bash
docker compose down
```

The Docker image builds the standalone Next.js chart app in
`app/procharts` and serves it on container port `3000`. The root
`docker-compose.yml` maps that service to host port `3000`.

### Optional Supabase Environment

The app works in a public signed-out mode when Supabase public environment
variables are absent. To connect the account UI to a Supabase project, provide
the public URL and key before starting Docker:

```bash
NEXT_PUBLIC_SUPABASE_URL="https://your-project.supabase.co" \
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="your-public-key" \
docker compose up --build
```

`NEXT_PUBLIC_SUPABASE_ANON_KEY` is also supported for deployments that still use
the older public anon-key name.

If a trusted reverse proxy fronts the app, `BACKTESTER_TRUSTED_CLIENT_IP_HEADER`
may name the one client-IP header that proxy strips and rewrites. Despite its
historical name, this is the shared client-identity contract for admin login,
backtester admission, and scanner export. Leave it unset for direct/public
Docker access; those boundaries then use one fail-closed `unknown` rate-limit
bucket instead of trusting spoofable forwarding headers. The repository's
loopback-only Cloudflare Tunnel deployment selects `cf-connecting-ip`
automatically; Kubernetes explicitly selects ingress-nginx's `x-real-ip`.

`SEC_EDGAR_USER_AGENT` is the contact SEC EDGAR asks automated clients for. Write it as
`<App name> <contact email>`, for example `ProCharting ops@example.com`. Two services read it:

- **The scanner's financials worker requires it.** Without a value that contains an email address
  or a URL, the worker sends no SEC request and logs one warning. It then refreshes TradingView
  financials only.
- **`/api/stocks/events` sends it** as the User-Agent on its SEC EDGAR requests (earnings dates for
  the VWAP Earnings anchor), and falls back to `ProCharting/1.0`. `www.sec.gov` refuses requests
  without a contact, while `data.sec.gov` and `efts.sec.gov` accept the default.

On the VM it goes in `/etc/procharts/app.env`. The deploy passes that file to the app container
whole. It also exports the file into the shell that runs the scanner's compose file, which forwards
`SEC_EDGAR_USER_AGENT` to the scanner.

### Redis Cache

Docker Compose starts a private Redis cache automatically. It shares cached
market catalogs, provider details, stock search results, quote batches and the
7-day stock candle envelope between app processes, plus rate limits and
admission. The market-data lake stays the candle authority; the cached envelope
only speeds up the opening load (`docs/architecture/chart-data-loading.md`).
Cache data is intentionally non-persistent and Redis is not exposed on a host
port.

The VM deployment (`scripts/deploy-vm.sh`) runs its own Redis from
`infra/redis` and sets `REDIS_URL` for the app. To use a managed Redis instead,
set the server-only `REDIS_URL` in the private runtime environment and
`PROCHARTS_REDIS_DEPLOY=off`. Without `REDIS_URL` the app falls back to its
per-process caches and limits. Never use a `NEXT_PUBLIC_` variable for the
Redis URL or credentials.

## Production Kubernetes

`infra/kubernetes` contains a production Kustomize base and overlay for a managed or multi-node
Kubernetes cluster. It deploys the standalone app, horizontally scalable market-data and scanner
APIs, singleton workers, a Unix-socket Python compiler sidecar, and an ephemeral private Redis
cache. PostgreSQL and Supabase remain external durable dependencies; no second database is created.
Kubernetes publishes multi-architecture images in dedicated `procharting-kubernetes-*` repositories
because the web proxy origin is frozen at build time and VM publishing must not overwrite the same
commit tag with a different environment or platform set. A protected manual publisher builds from
the selected protected-main commit, validates maximum BuildKit provenance and SPDX SBOMs, adds a
GitHub keyless artifact attestation, and promotes only the verified digest to its immutable SHA tag.

The checked-in production overlay is reviewable but intentionally not deployable: it contains a
placeholder hostname, Supabase origin, and image digests. `scripts/deploy-kubernetes.sh` resolves an
existing `sha-<full-commit>` release to immutable registry digests from an explicitly selected,
clean manifest revision. It creates a temporary release overlay, performs cluster preflight and
client/server skew checks without reading Secret objects, previews and applies an exact
ConfigMap-backed ApplySet inventory, and verifies the public build SHA through `/api/health` and
`/api/ready`.
The Namespace and pinned Pod Security labels live in the separate bootstrap layer.

The current production VM remains on its existing health-gated Docker deployment. It is not a safe
single-node Kubernetes target; migration is a separate blue/green cutover after a real cluster is
ready. See [`infra/kubernetes/README.md`](infra/kubernetes/README.md) for prerequisites, Secret
contracts, build/deploy commands, validation, rollback, and the migration runbook.

## Embed With An Iframe

Use the hosted app URL when you have a license for hosted embedding:

```html
<iframe
  src="https://procharts.thefiscalwire.com"
  title="ProCharting market chart"
  loading="lazy"
  allowfullscreen
  style="width: 100%; height: min(80vh, 760px); min-height: 520px; border: 0; display: block;"
></iframe>
```

For a self-hosted Docker deployment, replace `src` with the HTTPS URL that
points to your Docker-served ProCharting app:

```html
<iframe
  src="https://charts.your-domain.example"
  title="ProCharting market chart"
  loading="lazy"
  allowfullscreen
  style="width: 100%; height: min(80vh, 760px); min-height: 520px; border: 0; display: block;"
></iframe>
```

Recommended embedding notes:

- Serve production embeds over HTTPS.
- Give the iframe a stable height; the chart is an interactive application, not
  a small inline widget.
- Use a descriptive `title` for accessibility.
- If you add a restrictive `sandbox` attribute, test all interactions you need
  because authentication, popups, downloads, and fullscreen can be affected.
- Keep the iframe URL on an allowed licensed domain.

## Repository Layout

```text
Dockerfile                 # Docker build for the chart app
docker-compose.yml         # Local Docker run configuration
app/procharts/   # Standalone Next.js chart app
design/                    # Design system: DESIGN.md tokens/specs, WORKFLOW.md flow, gallery/ previews
packages/core/             # createChart API and renderer orchestration
packages/mcp/              # Standalone MCP server (stdio) for LLM scan/backtest tools
packages/prices/           # Optional normalized price-data client
packages/types/            # Shared TypeScript interfaces
packages/utils/            # Shared utilities
packages/webgl/            # WebGL2 renderer
packages/webgpu/           # WebGPU renderer
infra/supabase/            # Docker-only Supabase helper boundary
infra/kubernetes/          # Production Kustomize package and operations runbook
ARCHITECTURE.md            # Architecture index; topic files in docs/architecture/
```

## MCP Server (AI Market Tools)

ProCharting includes a Model Context Protocol (MCP) server for AI clients such
as Codex, Claude Code, Claude Desktop, Cursor, Kimi Code, and other
MCP-compatible tools. It uses the same market-data and ProScript engines as the
chart application.

The public hosted endpoint is:

```text
https://procharts.thefiscalwire.com/api/mcp
```

It requires no repository checkout, local build, Node.js installation, API key,
or authentication. See the [public MCP guide](https://procharts.thefiscalwire.com/docs/mcp-server)
or [Public Hosted Installation](#public-hosted-installation) for the quickest setup. Public
availability does not change the license terms.

### Available Tools

| Tool                 | Purpose                                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scan_market`        | Scan stocks, indices, crypto spot, and crypto futures with field filters, sorting, and pagination. US-stock rows carry TradingView scan data: market cap, sector, fundamentals, and index membership. |
| `validate_proscript` | Compile a ProScript v1 strategy and return validation errors with line numbers.                                                                                                                       |
| `backtest_proscript` | Fetch crypto candles or server-persisted stock/index candles and return backtest metrics, trades, and an equity curve.                                                                                |

The US-stock tools below cover universe selection, server-cached ProScript scans, and the durable
multi-symbol backtester behind `/backtester`. See
[Service-Backed US-Stock Tools](#service-backed-us-stock-tools) for their availability rules.

| Tool                       | Purpose                                                                                                                                                                                                                                      |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `screen_us_stocks`         | Filter US-listed stocks by index membership and market cap into a symbol list, screened from TradingView scan data (its universe, index membership, and market cap).                                                                         |
| `scan_us_stocks_proscript` | Evaluate any selected ProScript entry or exit signal across server-cached US-stock history. An index or market-cap universe is screened from TradingView scan data, and its matched rows carry TradingView's name, exchange, and market cap. |
| `start_us_backtest`        | Start a durable backtest across many US stocks (a symbol list or the whole universe) and return a run id.                                                                                                                                    |
| `get_us_backtest`          | Poll a run's status, progress, and portfolio summary.                                                                                                                                                                                        |
| `list_us_backtest_results` | Page per-symbol results ranked by net return, profit factor, drawdown, trade count, and other metrics.                                                                                                                                       |
| `list_us_backtest_trades`  | Page the run's closed-trade ledger with sorting and symbol filtering.                                                                                                                                                                        |
| `cancel_us_backtest`       | Request cancellation of a run.                                                                                                                                                                                                               |
| `get_us_backtest_guide`    | Scope rules, execution semantics, the 90% cache-coverage gate, and the hard limits.                                                                                                                                                          |

The local stdio server also reads company financials as a signed-in account; see
[Service-Backed US-Stock Tools](#service-backed-us-stock-tools) for when it is listed.

| Tool             | Purpose                                                                                                                                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_financials` | One US stock's Overview SEC cards, financial statements (income, balance sheet, cash flow), statistics (valuation, profitability, liquidity, solvency, per share), or dividends by fiscal year, from SEC filings and settled closes, as the chart's Financials view shows them. No TradingView data. |

`scan_us_stocks_proscript` is synchronous, stateless, and read-only. It defaults to the Russell
3000, the `enterLong` signal, `1d` bars, and 300 bars of history. A request can instead provide
explicit symbols or choose an index and market-cap universe, evaluate any declared entry or exit
signal, and sort matches by a named strategy series. Every result uses one common completed `asOf`
bar and reports cached-history coverage; callers receive matches and evidence, not a durable run,
SSH access, database credentials, or server environment variables. The
[public MCP guide](https://procharts.thefiscalwire.com/docs/mcp-server#scan-any-proscript-condition)
includes the complete `SPREAD 50/150 v6` example.

`backtest_proscript` is synchronous and tests one symbol, returning full detail
including an equity curve. It can use up to 5,000 server-persisted stock/index
bars or 1,500 crypto bars (1,000 on Binance spot and Bybit); its returned range
shows the history actually stored for that symbol and interval.
`start_us_backtest` is asynchronous and tests up to 500 symbols — or every US
listing — returning compact per-symbol rows you page through afterwards. Reach
for the first to iterate on a strategy, the second to find where it works.

The server does not place trades or connect to brokerage accounts. Market data
comes from public, keyless provider endpoints, and ProScript runs inside the
existing sandboxed, no-`eval` execution boundary.

### Service-Backed US-Stock Tools

`scan_us_stocks_proscript` and the five durable-run tools talk to a configured market-data service
over HTTP. The scanner is advertised whenever that service is available; durable-run tools are
additionally restricted to the trusted local stdio transport. For a local stdio server:

| Environment                                              | Tools listed                                                               |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| Nothing set                                              | The three core tools, plus `screen_us_stocks` and the guide                |
| `PROCHARTING_API_URL` **or** `MARKET_DATA_URL`           | …plus `scan_us_stocks_proscript` and the three read-only durable-run tools |
| …and `PROCHARTING_MCP_ENABLE_RUNS=1`                     | …plus `start_us_backtest` and `cancel_us_backtest`                         |
| …and `PROCHARTING_MCP_ENABLE_FULL_SCOPE=1`               | …and `start_us_backtest` accepts `scope: "full"`                           |
| `PROCHARTING_API_URL` **and** `PROCHARTING_ACCESS_TOKEN` | `get_financials`, when the URL is HTTPS or loopback HTTP                   |

| Variable                            | Meaning                                                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `PROCHARTING_API_URL`               | A ProCharting deployment, for example `https://procharts.thefiscalwire.com`.                                                                |
| `PROCHARTING_ACCESS_TOKEN`          | A signed-in Supabase access token for authenticated app requests. Sent only to HTTPS app URLs or loopback HTTP, never to `MARKET_DATA_URL`. |
| `MARKET_DATA_URL`                   | A self-hosted market-data service. Takes precedence when both are set.                                                                      |
| `PROCHARTING_MCP_ENABLE_RUNS`       | `1` allows starting and cancelling runs. Starting a run is the only write these tools perform.                                              |
| `PROCHARTING_MCP_ENABLE_FULL_SCOPE` | `1` allows whole-universe runs. Only one may be active across a deployment, and 1d is the finest timeframe.                                 |
| `PROCHARTING_MCP_TIMEOUT_MS`        | Per-request timeout. Defaults to 20000.                                                                                                     |

**An arbitrary-condition scan or durable run sends the strategy source to the configured host.**
The scanner evaluates it synchronously without creating or storing a durable run; a durable
backtest is executed and stored there. The other tools keep the local stdio guarantee below. Point
`MARKET_DATA_URL` at your own service if the source must not leave your infrastructure.

```bash
claude mcp add procharting-local \
  --env PROCHARTING_API_URL=https://procharts.thefiscalwire.com \
  --env PROCHARTING_ACCESS_TOKEN=<supabase-access-token> \
  --env PROCHARTING_MCP_ENABLE_RUNS=1 \
  -- node /absolute/path/to/ProCharting/packages/mcp/dist/index.js
```

Creating runs through `PROCHARTING_API_URL` requires the access token from a
signed-in Supabase session. The MCP client sends that token only to an HTTPS app
origin, except for literal loopback HTTP during local development. Supabase
access tokens expire; when one does, refresh the signed-in session (or sign in
again), update `PROCHARTING_ACCESS_TOKEN`, then restart or reconnect the MCP
server. `MARKET_DATA_URL` remains the trusted private-service option and never
receives this token.

`get_financials` reads `/api/financials` on `PROCHARTING_API_URL` with that token, under the
signed-in account's limits (120 requests a minute). It serves SEC-sourced data only: the
Overview's SEC cards, statements, statistics, and the dividends table. TradingView licenses its
data for display only, so the earnings, segments, and fund sections, and the statements of
depositary receipts and filers without SEC annual history, answer `source-not-offered`, and
`omittedRows` lists the ids of rows the screen shows from TradingView. A symbol's first fetch
answers `pending` with `retryAfterSeconds`; call again after that wait.

### Choose a Transport

| Transport   | Best for                                                  | Requirements                               | Data path                                                                                                                                                                                                                                 |
| ----------- | --------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hosted HTTP | Recommended public setup with no clone, build, or API key | A client that supports Streamable HTTP MCP | Tool arguments are sent to the public ProCharting host.                                                                                                                                                                                   |
| Local stdio | Development, strategy privacy, and self-hosted workflows  | Repository checkout, Node.js, and a build  | Core strategy code and computation stay on your machine; market requests go directly to public providers. Service-backed scans and durable runs are the exceptions — see [Service-Backed US-Stock Tools](#service-backed-us-stock-tools). |

Do not configure both transports under the same server name. Use local stdio
when strategies or parameters should not be sent to a hosted service.

### Public Hosted Installation

**Recommended — no clone or build required.**

The hosted endpoint is public, stateless, and uses the Streamable HTTP MCP
transport:

```text
https://procharts.thefiscalwire.com/api/mcp
```

This is a protocol endpoint, not a web page; opening it directly in a browser
may show a blank, long-lived response. Register the URL in an MCP client.

Run the commands below from any directory. `mcp add` creates the client
registration; `mcp get` only displays a registration that already exists.

#### Connect Codex

The terminal command requires the Codex CLI to be installed and available on
your `PATH`. If `codex --version` reports `command not found`, install the
[Codex CLI](https://developers.openai.com/codex/cli/). On macOS or Linux, the
official standalone installer is:

```bash
curl -fsSL https://chatgpt.com/codex/install.sh | sh
```

Open a new terminal, then register and verify the public server:

```bash
codex --version
codex mcp add procharting \
  --url https://procharts.thefiscalwire.com/api/mcp
codex mcp get procharting
```

Codex stores the registration in `~/.codex/config.toml`, shared by the Codex
CLI, desktop app, and IDE extension on the same host. Restart an active client
after adding the server, then run `/mcp` inside Codex to confirm that
`procharting` is enabled.

You can also add it without the CLI in the ChatGPT desktop app: open
**Settings → MCP servers → Add server**, enter `procharting` as the name,
choose **Streamable HTTP**, enter the public endpoint URL above, save, and
restart the app.

#### Connect Claude Code

Use `user` scope so the public server is available from every directory:

```bash
claude mcp add --scope user --transport http procharting \
  https://procharts.thefiscalwire.com/api/mcp
claude mcp get procharting
```

Start a new Claude Code session, then run `/mcp` to confirm that `procharting`
is connected.

#### Connect Another MCP Client

For clients that accept remote MCP configuration as JSON, merge this entry
into the existing `mcpServers` object:

```json
{
  "mcpServers": {
    "procharting": {
      "url": "https://procharts.thefiscalwire.com/api/mcp"
    }
  }
}
```

The client must support Streamable HTTP MCP. Native and server-side clients can
connect directly; a browser page cannot call the endpoint cross-origin. For a
self-hosted deployment, replace the hostname with the HTTPS origin serving
ProCharting and keep `/api/mcp` as the path.

The public deployment exposes the core scan, validation, and single-symbol backtest tools,
`screen_us_stocks`, `get_us_backtest_guide`, and the read-only, stateless
`scan_us_stocks_proscript` tool. It exposes no durable-run tools and no `get_financials`; starting,
inspecting, and cancelling durable multi-symbol runs and reading financials remain local-stdio
capabilities as described in
[Service-Backed US-Stock Tools](#service-backed-us-stock-tools).

If `procharting` is already registered as a local stdio server, either keep
that registration and use `procharting-public` as the hosted name, or remove it
intentionally before adding the public endpoint. Existing
`procharting-remote` registrations continue to work and do not need renaming.

### Local Installation (Privacy and Self-Hosting)

#### Prerequisites

- Git.
- Node.js 18 or newer.
- pnpm 10.17.0 or another pnpm 10 release. The repository pins its package
  manager in `package.json`.
- Access to this repository and the appropriate ProCharting license.

#### 1. Clone and build

```bash
git clone https://github.com/rabinovich101/ProCharting.git
cd ProCharting
corepack enable
pnpm install --frozen-lockfile
pnpm --filter procharting-mcp build
```

The build creates a standalone executable bundle at
`packages/mcp/dist/index.js`. No API key or MCP-specific environment variable
is required.

#### 2. Connect Codex

From the repository root on macOS or Linux:

```bash
MCP_ENTRY="$(pwd)/packages/mcp/dist/index.js"
codex mcp add procharting-local -- node "$MCP_ENTRY"
codex mcp get procharting-local
```

From PowerShell on Windows:

```powershell
$McpEntry = (Resolve-Path ".\packages\mcp\dist\index.js").Path
codex mcp add procharting-local -- node "$McpEntry"
codex mcp get procharting-local
```

Restart the Codex desktop app or IDE extension after adding the server. For the
Codex CLI, start a new session. Run `/mcp` inside Codex to confirm that
`procharting-local` is enabled.

Codex stores shared MCP configuration in `~/.codex/config.toml`. To configure
the server manually, add the following and replace the placeholder with an
absolute path:

```toml
[mcp_servers.procharting-local]
command = "node"
args = ["/absolute/path/to/ProCharting/packages/mcp/dist/index.js"]
enabled = true
startup_timeout_sec = 10
tool_timeout_sec = 120
```

For a trusted repository, the same table can be placed in
`.codex/config.toml` to scope it to that project.

#### 3. Connect Claude Code

From the repository root on macOS or Linux:

```bash
MCP_ENTRY="$(pwd)/packages/mcp/dist/index.js"
claude mcp add procharting-local -- node "$MCP_ENTRY"
claude mcp get procharting-local
```

From PowerShell on Windows:

```powershell
$McpEntry = (Resolve-Path ".\packages\mcp\dist\index.js").Path
claude mcp add procharting-local -- node "$McpEntry"
claude mcp get procharting-local
```

Start a new Claude Code session, then run `/mcp` to confirm that
`procharting-local` is connected. A server added during a session is picked up
by the next one.

Claude Code stores the registration in one of three scopes, selected with
`--scope`:

| Scope             | Stored in                      | Use it for                                                  |
| ----------------- | ------------------------------ | ----------------------------------------------------------- |
| `local` (default) | `~/.claude.json`, per project  | A personal checkout on a single machine.                    |
| `user`            | `~/.claude.json`, all projects | Reaching the server from any directory on the same machine. |
| `project`         | `.mcp.json` in the repository  | Sharing one configuration with collaborators.               |

Prefer `local` or `user`, because both record the absolute path of your own
checkout. Choose `project` only when every collaborator clones to the same path,
because `.mcp.json` is committed to the repository.

#### 4. Connect a JSON-configured client

Open the client's MCP settings and merge this server into its existing
`mcpServers` object:

```json
{
  "mcpServers": {
    "procharting-local": {
      "command": "node",
      "args": ["/absolute/path/to/ProCharting/packages/mcp/dist/index.js"]
    }
  }
}
```

Use an absolute path. On Windows, JSON paths must escape backslashes, for
example `C:\\Users\\you\\ProCharting\\packages\\mcp\\dist\\index.js`.
The settings location and restart action vary by client; preserve any other MCP
servers already present in the file.

### Verify the Installation

Check the public Codex registration:

```bash
codex mcp list
codex mcp get procharting
```

Check the public Claude Code registration, which also reports connection
health:

```bash
claude mcp list
claude mcp get procharting
```

For a local stdio registration, replace `procharting` with
`procharting-local` in those commands.

For a protocol-level local check, open the server with the official MCP
Inspector and confirm that the tools are listed — six with no environment set,
and up to thirteen with a durable backtester, runs and an access token configured:

```bash
npx -y @modelcontextprotocol/inspector \
  node /absolute/path/to/ProCharting/packages/mcp/dist/index.js
```

Then try prompts such as:

- `Use ProCharting to scan crypto spot markets for RSI below 30.`
- `Validate this ProScript strategy and explain every compiler error: ...`
- `Backtest this ProScript strategy on BTCUSDT using Binance daily candles: ...`
- `Screen the Nasdaq 100 for companies above $200B and show me the first ten symbols.`

For the safest strategy workflow, call `validate_proscript` before
`backtest_proscript`.

### Update or Remove the Server

The public hosted registration requires no local update. For a local stdio
installation, rebuild after pulling a new version. Its registration does not
need to change while the checkout remains at the same path:

```bash
git pull --ff-only
pnpm install --frozen-lockfile
pnpm --filter procharting-mcp build
```

Restart clients that keep the stdio process running. To remove the public or
local Codex registration:

```bash
codex mcp remove procharting
codex mcp remove procharting-local
```

To remove the public or local Claude Code registration, pass the scope used
when it was added:

```bash
claude mcp remove procharting --scope user
claude mcp remove procharting-local --scope local
```

For other clients, remove the corresponding entry from `mcpServers` and
restart the client.

### MCP Troubleshooting

| Problem                                                | Fix                                                                                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `codex` is not found                                   | Install the Codex CLI using the official link in Public Hosted Installation, open a new terminal, and run `codex --version`.                                       |
| `node` or `pnpm` is not found                          | Install Node.js 18+ and enable pnpm with `corepack enable`, then open a new terminal.                                                                              |
| The client reports `ENOENT` or cannot start the server | Run the MCP build command and configure the absolute path to `packages/mcp/dist/index.js`.                                                                         |
| The server is configured but its tools are missing     | Restart the desktop app or IDE extension, or start a new CLI session, then check `/mcp`.                                                                           |
| The repository was moved or renamed                    | Remove the old registration and add it again using the new absolute path.                                                                                          |
| Claude Code does not list the server in another folder | The default `local` scope is per project. Re-add it with `--scope user` to reach it from any directory.                                                            |
| A backtest times out                                   | Increase the client's MCP tool timeout. The Codex example above uses 120 seconds.                                                                                  |
| Market data requests fail                              | Confirm internet access and retry later; upstream public providers can rate-limit requests or experience outages.                                                  |
| A client rejects the hosted URL                        | Confirm that the client supports streamable HTTP MCP. Otherwise use the local stdio transport.                                                                     |
| JSON configuration does not load                       | Validate the JSON, escape Windows backslashes, and merge the entry without replacing the client's existing `mcpServers` object.                                    |
| `scan_us_stocks_proscript` is missing                  | Set `PROCHARTING_API_URL` or `MARKET_DATA_URL` in the local server's environment. The hosted server is already configured.                                         |
| `The durable US-stock backtester is not configured`    | Set `PROCHARTING_API_URL` or `MARKET_DATA_URL` in the server's environment. See [Service-Backed US-Stock Tools](#service-backed-us-stock-tools).                   |
| `start_us_backtest` is missing or refuses to run       | Set `PROCHARTING_MCP_ENABLE_RUNS=1`, and `PROCHARTING_MCP_ENABLE_FULL_SCOPE=1` for whole-universe runs. Both are off by default because starting a run is a write. |
| A durable run reports many failed symbols              | The cache holds less than 90% of the requested bars for those symbols. Lower `bars`, or call `list_us_backtest_results` with `status: "error"` to see which ones.  |
| Results come back with a `warning` about ranking       | The market-data service predates result sorting and answered in symbol order. Upgrade it, or page through the run.                                                 |

Using the MCP server does not grant additional ProCharting license rights.

## Troubleshooting

| Problem                                              | Fix                                                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Docker Compose is not available                      | Install Docker Desktop or Docker Engine with the Compose v2 plugin, then rerun `docker compose up --build`.              |
| Host port `3000` is already in use                   | Change the host-side port in `docker-compose.yml`, for example `3001:3000`, then open `http://localhost:3001`.           |
| Account buttons show that accounts are not connected | Provide `NEXT_PUBLIC_SUPABASE_URL` and either `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` or `NEXT_PUBLIC_SUPABASE_ANON_KEY`. |
| Iframe is too short or clipped                       | Increase the iframe height or use a responsive wrapper with a minimum height of at least `520px`.                        |

## Support The Project

If you want to contribute to ProCharting by supporting the project, you can use
one of these crypto addresses:

| Network         | Address                                        |
| --------------- | ---------------------------------------------- |
| Bitcoin         | `bc1qfk3wug57fqt42m7ghtvuvlghwk9v6h4x28uryw`   |
| Solana          | `GV64YGniKMgrk8v992hkuNVzvt7soGQL9vqWtDGge8ry` |
| Ethereum        | `0x88C8cAfd5D0163994A9C4099640ebDF1db604F11`   |
| BNB Smart Chain | `0x88C8cAfd5D0163994A9C4099640ebDF1db604F11`   |

Voluntary support does not grant a license, usage rights, redistribution
rights, or permission to embed ProCharting without prior written approval.

## License

Proprietary. See [LICENSE](LICENSE). ProCharting is not open-source software
and is not free to use without a written paid license from Oleg Rabinovich.
