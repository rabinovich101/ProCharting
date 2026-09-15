# ProCharting Python runner

This service accepts a deliberately small Python strategy syntax and lowers it
to the existing ProScript runtime. Despite the directory name, it does **not**
run user Python: source is parsed with `ast`, every accepted node is validated,
and approved nodes are rendered as ProScript. User source is never passed to
`exec`, `eval`, Python imports, subprocesses, or executable-bytecode compilation.

## Supported SDK

Import the names a strategy uses directly from `procharting`, without aliases:

```python
from procharting import strategy, ema, rsi, crossover, crossunder, enter_long, exit_long, stop_loss

strategy(
    "EMA momentum",
    initial_capital=10000,
    commission=0.1,
    slippage=0.05,
    position_size=100,
)
fast = ema(close, 12)
slow = ema(close, 26)
momentum = rsi(close, 14)
enter_long(crossover(fast, slow) and momentum > 50)
exit_long(crossunder(fast, slow))
stop_loss(3)
```

The complete import surface is:

- Declaration: `strategy`
- Indicators: `sma`, `ema`, `rsi`, `rma`, `highest`, `lowest`, `atr`,
  `percentile`
- Crosses: `crossover`, `crossunder`
- Orders: `enter_long`, `exit_long`, `enter_short`, `exit_short`
- Risk: `stop_loss`, `trailing_stop`

`strategy()` accepts a literal title and the optional numeric keyword settings
`initial_capital`, `commission`, `slippage`, and `position_size`. The latter
three are percentages. A numeric `stop_loss(3)` or `trailing_stop(3)` is also a
percentage. An indicator-based risk distance uses a positive fixed multiple,
for example `stop_loss(2 * atr14)`.

Series expressions may reference `open`, `high`, `low`, `close`, `volume`,
`bar_index`, or an earlier simple-name series assignment. They support finite
numbers, approved indicator/cross calls with positional arguments, `+ - * /`,
one comparison at a time, and `and`, `or`, and `not`.

## Supported indicator SDK

The same grammar lowers a chart study when it is sent to `/compile/indicator`.
An indicator declares itself, defines series, and plots them; it has no orders,
no risk exits, and no capital:

```python
from procharting import indicator, ema, plot

indicator("EMA ribbon", overlay=True)
fast = ema(close, 9)
slow = ema(close, 21)
plot(fast)
plot(slow)
```

The indicator import surface is:

- Declaration: `indicator`
- Indicators: `sma`, `ema`, `rsi`, `rma`, `highest`, `lowest`, `atr`,
  `percentile`
- Crosses: `crossover`, `crossunder`
- Output: `plot`

`indicator()` accepts a literal title and one optional keyword, `overlay`, whose
value must be `True` or `False` — `True` draws on price, `False` opens an
oscillator pane, and omitting it leaves the ProScript default. `plot()` takes a
defined series name or a base series, never an inline expression, and at most
five plots are allowed. `overlay`, `plot`, `indicator`, `true`, and `false` are
reserved series names here in addition to the strategy reserved words.

The two SDKs are disjoint: importing `enter_long` into an indicator or `plot`
into a strategy is rejected by name rather than silently ignored.

## Security boundary

Everything outside the grammar is rejected, including all other imports,
aliases, attributes, subscripts, arbitrary calls, keyword arguments in
expression calls, strings outside the strategy title, booleans, `None`,
functions, classes, loops, comprehensions, lambdas, async syntax, dunder names,
and compound assignment targets. Inputs are capped at 20,000 characters, 400
lines, and 2,000 AST nodes. The HTTP body is capped at 100 KiB.
The lowered ProScript is independently capped at 20,000 characters and 400
lines, and JSON responses are capped at 64 KiB.

This AST compiler is a defense-in-depth replacement for Python execution, not a
general-purpose Python sandbox. Adding a new AST node or SDK call requires an
explicit validator and renderer branch.

Output statements begin on their Python AST line whenever possible. Imports
become blank output lines. A `strategy()` call expands to a ProScript declaration
plus its configured setting lines, so later statements shift only when there
are not enough following blank lines. Source mapping after that expansion is
therefore best-effort.

## Unix-socket HTTP API

Production exposes HTTP only through
`/run/python-runner/compiler.sock`, a Unix-domain socket shared read-only with
market-data. The runner container uses `network_mode: none`, so the compiler
has no TCP network interface and cannot initiate network requests. The socket
is mode `0660`; startup removes an old socket only after proving it is a socket
with no listener and rechecking its inode. It refuses to replace a regular
file, a changed path, or a live listener.

- `GET /health` returns
  `{"status":"ok","runtimeVersion":"python-ast-v1","execution":"ast-only"}`.
- `POST /compile` requires `Content-Type: application/json` and exactly
  `{"source":"..."}`. Success returns
  `{"runtimeVersion":"python-ast-v1","proscriptSource":"..."}`.
- `POST /compile/indicator` takes the same body and returns the same shape,
  lowering the source as an indicator instead of a strategy. The route, not a
  body field, selects the program kind, so the request schema stays one field
  wide.
- Validation failures return HTTP 400 with
  `{"runtimeVersion":"python-ast-v1","error":"...","line":1,"column":1}`.
  Locations are one-based and may be `null` for whole-program errors. Every
  JSON response carries the pinned runtime version.

The service does not emit an identifying `Server` response header, does not log
source, URLs, exception messages, or peer details, closes each connection, and
emits `no-store`/`nosniff` headers. Accepted sockets have a five-second idle
read/write timeout, and `Expect: 100-continue` is rejected before a client can
reserve a handler while withholding its body.

At most four compile requests are admitted by default. Additional compile
requests fail immediately with HTTP 503 and `Retry-After: 1`; set
`MAX_CONCURRENT_COMPILATIONS` from 1 through 32 to tune that bound.

## Run and test

Python 3.12 is the production runtime. The package has no third-party runtime
dependencies.

```sh
python3 -m unittest discover -s tests -v
# Local TCP is available only when no Unix socket path is configured.
HOST=127.0.0.1 PORT=8080 python3 -m python_runner.server
```

The container runs as an unprivileged user and does not need a writable root
filesystem:

```sh
docker build -t procharting-python-runner .
docker volume create procharting-python-runner-socket
docker run --read-only --network none --cap-drop=ALL \
  -v procharting-python-runner-socket:/run/python-runner \
  procharting-python-runner
```
