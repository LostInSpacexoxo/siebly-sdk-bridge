# siebly-sdk-bridge v0.2.0

## Install from npm

Use **Node.js 20+**.

```sh
npx -y siebly-sdk-bridge --help
# or install the binary globally
npm install --global siebly-sdk-bridge
siebly-sdk-bridge --version
```

## Install from GitHub

```sh
npm install --global github:LostInSpacexoxo/siebly-sdk-bridge
siebly-sdk-bridge --version
```

**Hyperliquid write notice.** The Hyperliquid SDK uses referral code **`SIEBLY`**. A live write can set the referral and trigger main-wallet approval of a **0.1% builder fee**. Read the warning returned by `orders.preview`, `orders.place` and `orders.cancel` before confirming a write. Dry-run calls show the notice without requesting approval.

One local Node process gives Python, Go, Rust, C#, Java and OpenAPI-generated clients access to ten exchanges. The bridge uses the Siebly SDKs because they are easy to use — request signing, WebSocket reconnects, and TypeScript types come with each integration. The bridge routes order submissions and cancellations through those SDKs, preserving their broker headers, referral fields and client order ID prefixes.

## Start the bridge

```sh
siebly-sdk-bridge                         # stdio NDJSON, dry-run
siebly-sdk-bridge --stdio --exchanges binance,kraken
siebly-sdk-bridge --http --host 127.0.0.1 --port 8765
siebly-sdk-bridge --http --port 0          # prints {"url":"..."} to stderr
siebly-sdk-bridge openapi > openapi.json  # no listening server required
siebly-sdk-bridge --help
```

The HTTP default is `127.0.0.1:8765`. Set `SIEBLY_BRIDGE_TOKEN` in the server environment to require bearer authentication on `/v1/*` and `/rpc`. The CLI also accepts `--auth-token "$SIEBLY_BRIDGE_TOKEN"`. Health and schema discovery are public. Use the bridge bearer token exclusively for HTTP authentication. Exchange credentials belong in the sidecar environment. Only the SSE route accepts query parameters. The service rejects unknown request fields and unsupported headers. Browser-origin requests are disabled.

### JSON-RPC over stdio

Send one JSON-RPC 2.0 message per UTF-8 line. Here is a request and its captured offline output with the default configuration.

```sh
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"bridge.health"}' | siebly-sdk-bridge
```

```json
{"jsonrpc":"2.0","id":1,"result":{"ok":true,"mode":"dry-run","version":"0.2.0","exchanges":["gateio","kucoin","coinbase","kraken","htx","hyperliquid","binance","bybit","okx","bitget"],"caps":{"maxNotionalUsd":"100","maxOpenOrders":10}}}
```

Correlate replies by `id`. Notifications omit the ID and receive no reply. A batch produces one response array, omitting notifications. EOF drains pending stdio requests. SIGINT and SIGTERM stop the sidecar. Status messages use stderr. The request size limit is 1 MiB per line or HTTP body.

### HTTP REST and JSON-RPC

```sh
curl -fsS http://127.0.0.1:8765/healthz
curl -fsS http://127.0.0.1:8765/openapi.json > openapi.json
curl -fsS http://127.0.0.1:8765/v1/exchanges
curl -fsS --json '{"symbol":"BTC/USDT","market":"spot","exchanges":["binance","bybit"]}' \
  http://127.0.0.1:8765/v1/market/quote
curl -fsS --json '{"exchange":"kraken","symbol":"BTC/USD","market":"perp","depth":5}' \
  http://127.0.0.1:8765/v1/market/order-book
curl -fsS --json '{"exchange":"coinbase","symbol":"BTC/USD","market":"spot","interval":"5m","limit":12}' \
  http://127.0.0.1:8765/v1/market/candles
curl -fsS --json '{"exchange":"binance","symbol":"BTC/USDT","market":"spot","side":"buy","quantity":"0.0002","price":"50000"}' \
  http://127.0.0.1:8765/v1/orders/preview
curl -fsS --json '{"jsonrpc":"2.0","id":"venues","method":"bridge.exchanges"}' \
  http://127.0.0.1:8765/rpc
```

For protected endpoints on an authenticated server, add `-H "Authorization: Bearer $SIEBLY_BRIDGE_TOKEN"`. REST returns the method result directly. Errors carry `error.code`, `error.message` and `error.data.kind`. JSON-RPC uses the standard protocol error codes and application codes in the −32000 range. RPC notifications over HTTP return 204.

### Stream market data

For Server-Sent Events, `curl -N` displays each event as it arrives. On a server with bearer auth enabled, add `-H "Authorization: Bearer $SIEBLY_BRIDGE_TOKEN"`.

```sh
curl -N 'http://127.0.0.1:8765/v1/stream/market?exchange=binance&symbol=BTC%2FUSDT&channels=bbo,orderbook,trades&depth=5'
```

The first event is `ready`. Each `market` event identifies the venue, canonical symbol, market, channel, upstream source and bridge time (`ts`, Unix milliseconds). An `error` event identifies a recoverable venue failure. Keepalive comments arrive every 15 seconds. Close the connection to stop the feed.

| Channel | Data |
| --- | --- |
| `bbo` | `bidPrice`, `bidSize`, `askPrice`, `askSize`, `midPrice`, `spreadBps` |
| `orderbook` | Full replacement snapshot. `bids` and `asks` are sorted arrays of `[price, baseQuantity]` up to the requested `depth`. |
| `trades` | One print per event. `tradeId` is a string, `side` is the taker's `buy` or `sell`, and `timestamp` is the venue time in Unix milliseconds. |

Price, size, spread and trade timestamp values are decimal strings. Streaming accepts `market=spot` (default) or `linear`. The default channel is `bbo`. Depth defaults to 10 and accepts 1–50. The `intervalMs` option controls the delay between SDK polls, from 500 to 10000 ms (default 2000).

Hyperliquid uses SDK WebSocket snapshots and trade prints. Binance, Coinbase and Gate spot trades, plus Bybit and Bitget spot and linear trades, also use SDK WebSockets. The other feeds poll public SDK depth or recent-trade methods, retaining decimal precision and converting contract counts to base size. The `source` field identifies the upstream as `ws` or `poll` on either client transport. Polling emits recent prints on subscribe and de-duplicates overlapping windows. A busy market can produce more trades between polls than the venue returns in one window.

For WebSocket, open `ws://127.0.0.1:8765/v1/ws/market`. Set the same Authorization header on the upgrade when bearer auth is configured. For example, with `wscat` installed, run the following command and enter one JSON message per line.

```sh
wscat -c ws://127.0.0.1:8765/v1/ws/market
```

```jsonl
{"op":"subscribe","exchange":"binance","symbol":"BTC/USDT","market":"spot","channels":["bbo","trades"]}
{"op":"unsubscribe","exchange":"binance","symbol":"BTC/USDT","market":"spot","channels":["trades"]}
{"op":"ping"}
```

Replies carry a `type` of `subscribed`, `market`, `unsubscribed`, `pong` or `error`. The example leaves BBO active. A socket can hold 20 distinct exchange, market, symbol and channel combinations. Subscribing to an active channel is idempotent. To change its depth or interval, unsubscribe and subscribe again.

### Preview a batch of orders

Both transports accept 1–20 existing preview requests, with the order market spelled `spot` or `perp`. The batch runs only the preview pipeline, including on a server started with `--live`.

```sh
orders='{"orders":[{"exchange":"binance","symbol":"BTC/USDT","market":"spot","side":"buy","price":"50000","quantity":"0.0002"},{"exchange":"binance","symbol":"BTC/USDT","market":"spot","side":"buy","price":"49000","quantity":"0.0002"}]}'
curl -fsS --json "$orders" http://127.0.0.1:8765/v1/orders/preview-batch

# The same JSON-RPC request works over stdio or POST /rpc.
printf '{"jsonrpc":"2.0","id":1,"method":"preview_orders_batch","params":%s}\n' "$orders" | siebly-sdk-bridge --stdio
```

`items` preserves input order and zero-based indices. A completed leg has `ok: true` and a full `preview`, including broker mapping and `valid`. An over-cap leg retains its calculated notional and has `preview.valid: false`. A malformed, disabled or failed leg has `ok: false` and a structured `error`.

`totalNotionalUsd` sums every calculated risk notional, including over-cap legs. `maxNotionalUsd` is the configured cap. `validCount` counts valid previews. `allWithinItemCap` requires every leg to complete within its individual cap. `aggregateWithinCap` requires complete notionals and a total at or below that same cap. `hyperliquidFeeDisclosure` contains the referral and builder-fee notice when the batch includes Hyperliquid, and is otherwise null.

### Captured public Testnet output

These excerpts came from a keyless dry-run bridge connected to the public Binance Spot Testnet. Run `npm run build && node scripts/verify-streams.mjs` to capture a fresh batch summary, SSE event and WebSocket frame.

**Batch summary**

```json
{"total":2,"validCount":2,"invalidCount":0,"totalNotionalUsd":"19.8","maxNotionalUsd":"100","allValid":true,"allWithinItemCap":true,"aggregateWithinCap":true,"hyperliquidFeeDisclosure":null}
```

**SSE BBO**

```text
event: market
data: {"channel":"bbo","exchange":"binance","symbol":"BTC/USDT","market":"spot","source":"poll","ts":1798142584329,"data":{"bidPrice":"48296.66","bidSize":"23.36589","askPrice":"48296.67","askSize":"7.1602","midPrice":"48296.665","spreadBps":"0.0020705363403456532661209630105929674440253793921381528103441510920060422391483967"}}
```

**WebSocket trade**

```json
{"type":"market","channel":"trades","exchange":"binance","symbol":"BTC/USDT","market":"spot","source":"ws","ts":1798142585311,"data":{"tradeId":"1674743","price":"48347.02","quantity":"0.00198","side":"buy","timestamp":"1798142585242"}}
```

### Methods

| JSON-RPC method | REST route | Parameters |
| --- | --- | --- |
| `bridge.health` | `GET /healthz` | None. `initialize` is an RPC alias. |
| `bridge.exchanges` | `GET /v1/exchanges` | None |
| `market.quote` | `POST /v1/market/quote` | `symbol`, `market`, optional `exchanges` array |
| `market.orderBook` | `POST /v1/market/order-book` | `exchange`, `symbol`, `market`, optional `depth` (1–100) |
| `market.candles` | `POST /v1/market/candles` | `exchange`, `symbol`, `market`, `interval`, optional `limit` (1–500) |
| `market.fundingRate` | `POST /v1/market/funding-rate` | `symbol`, optional `exchanges` array. Perpetuals only. |
| `market.estimateSlippage` | `POST /v1/market/slippage` | Quote parameters, `side`, exactly one of `quantity` and `notional`, optional `depth` |
| `orders.round` | `POST /v1/orders/round` | Limit order |
| `orders.preview` | `POST /v1/orders/preview` | Limit order |
| `preview_orders_batch` | `POST /v1/orders/preview-batch` | `orders` array of 1–20 preview requests |
| `orders.place` | `POST /v1/orders/place` | Limit order, optional `confirmLive` |
| `orders.cancel` | `POST /v1/orders/cancel` | `exchange`, `market`, `symbol`, exactly one of `orderId` and `clientOrderId`, optional `confirmLive` |
| `account.balances` | `POST /v1/account/balances` | `exchange` |
| `account.positions` | `POST /v1/account/positions` | `exchange` |
| `account.openOrders` | `POST /v1/account/open-orders` | `exchange`, optional `market` and `symbol` |

Use decimal **strings** for prices, base quantities and quote notionals. Request/response market methods and order previews use `spot` or `perp`. Supported intervals are `1m`, `5m`, `15m`, `1h`, `4h` and `1d`. Candles are ordered by opening time (Unix milliseconds), include the current bucket if available, and may contain gaps. Funding rates are fractions. Unavailable fields such as the next funding time are nullable. A multi-venue result contains an entry per exchange with either `value` or `error`. Only full visible fills qualify for slippage's `bestVenue` (lowest buy VWAP or highest sell VWAP).

Use the venue's settlement currency in the pair. For example, use `BTC/USD` on Kraken Futures and `BTC/USDC` on Coinbase Global. Hyperliquid spot maps `BTC/USDC` and `ETH/USDC` to the wrapped base assets. Order books sort bids descending and asks ascending before trimming depth. Sizes are in base units. Private open orders also report their native `quantityUnit`.

### Order controls

A limit order specifies `exchange`, `market`, `symbol`, `side`, `quantity` and `price`. Optional fields include `timeInForce` (GTC, IOC, FOK or POST_ONLY subject to venue support), `reduceOnly` (perps) and `clientOrderId`. Preview returns rounded values, live instrument rules, a risk calculation, warnings, and the SDK package, class, method and payload. The payload view serializes decimal arguments as strings. Each invocation prepares a fresh order and can generate a new SDK client ID.

```sh
siebly-sdk-bridge --http --live --exchanges binance --max-notional-usd 100 --max-open-orders 10
```

Placement and cancellation default to dry-run even on this server. Each actual write requires `confirmLive: true`, `--live` and the venue's environment credentials. A dry-run server rejects an explicit live confirmation. Cancellation verifies exactly one matching order on the requested instrument.

The default USD notional cap is 100. Buy prices round down, sell prices round up, and base quantities round down. The pre-submission check uses rounded quantity and the greater of the sell limit and current best bid for a sell. USD, USDT and USDC are valued at parity for this check. Actual fills depend on venue prices at execution. An over-cap preview returns `valid: false`. An over-cap placement fails in both modes. Before live placement the bridge checks the venue's open orders across supported spot and linear perp markets. An unavailable count or a count at the cap blocks placement. The default count cap is 10. Simultaneous placements on one venue are guarded within a single sidecar process. If a submission or cancellation is unconfirmed, reconcile against the exchange before retrying.

## Other languages

With HTTP running locally, these one-line calls read the same health document.

**Python** (standard library)

```python
import urllib.request; print(urllib.request.urlopen("http://127.0.0.1:8765/healthz", timeout=5).read().decode())
```

**Go** (inside a function with `net/http`, `time`, `io` and `os` imported)

```go
r, err := (&http.Client{Timeout: 5*time.Second}).Get("http://127.0.0.1:8765/healthz"); if err != nil { panic(err) }; defer r.Body.Close(); io.Copy(os.Stdout, r.Body)
```

**Rust** (inside a function returning `Result`, with the `reqwest` blocking feature)

```rust
println!("{}", reqwest::blocking::get("http://127.0.0.1:8765/healthz")?.error_for_status()?.text()?);
```

For typed REST clients, feed the output of `siebly-sdk-bridge openapi` into an OpenAPI 3.1 generator. Use its base URL setting to point the generated client at the local listening URL.

## SDKs and credentials

Public market reads, rounding and dry-run orders are keyless. Set credentials only on the process that runs the bridge. Use read access for account queries and trading permission for live writes.

| Exchange | Pinned npm SDK | Source | Environment variables |
| --- | --- | --- | --- |
| `gateio` | [gateio-api 1.8.0](https://www.npmjs.com/package/gateio-api/v/1.8.0) | [GitHub](https://github.com/sieblyio/gateio-api) | `GATEIO_API_KEY`, `GATEIO_API_SECRET` |
| `kucoin` | [kucoin-api 2.8.0](https://www.npmjs.com/package/kucoin-api/v/2.8.0) | [GitHub](https://github.com/sieblyio/kucoin-api) | `KUCOIN_API_KEY`, `KUCOIN_API_SECRET`, `KUCOIN_API_PASSPHRASE` |
| `coinbase` | [coinbase-api 1.5.0](https://www.npmjs.com/package/coinbase-api/v/1.5.0) | [GitHub](https://github.com/sieblyio/coinbase-api) | `COINBASE_API_KEY`, `COINBASE_API_SECRET` (CDP private key) |
| `hyperliquid` | [@siebly/hyperliquid-api 1.1.0](https://www.npmjs.com/package/@siebly/hyperliquid-api/v/1.1.0) | [GitHub](https://github.com/sieblyio/hyperliquid-api) | `HYPERLIQUID_ACCOUNT_ADDRESS` for address-only reads, `HYPERLIQUID_PRIVATE_KEY` for writes |
| `kraken` | [@siebly/kraken-api 1.3.0](https://www.npmjs.com/package/@siebly/kraken-api/v/1.3.0) | [GitHub](https://github.com/sieblyio/kraken-api) | `KRAKEN_API_KEY`, `KRAKEN_API_SECRET`, `KRAKEN_FUTURES_API_KEY`, `KRAKEN_FUTURES_API_SECRET` |
| `htx` | [@siebly/htx-api 1.2.0](https://www.npmjs.com/package/@siebly/htx-api/v/1.2.0) | [GitHub](https://github.com/sieblyio/htx-api) | `HTX_API_KEY`, `HTX_API_SECRET`, `HTX_ACCOUNT_ID` for spot execution |
| `binance` | [binance 3.8.0](https://www.npmjs.com/package/binance/v/3.8.0) | [GitHub](https://github.com/sieblyio/binance) | `BINANCE_API_KEY`, `BINANCE_API_SECRET` |
| `bybit` | [bybit-api 4.10.1](https://www.npmjs.com/package/bybit-api/v/4.10.1) | [GitHub](https://github.com/sieblyio/bybit-api) | `BYBIT_API_KEY`, `BYBIT_API_SECRET` |
| `okx` | [okx-api 3.3.1](https://www.npmjs.com/package/okx-api/v/3.3.1) | [GitHub](https://github.com/sieblyio/okx-api) | `OKX_API_KEY`, `OKX_API_SECRET`, `OKX_API_PASSPHRASE` |
| `bitget` | [bitget-api 3.4.0](https://www.npmjs.com/package/bitget-api/v/3.4.0) | [GitHub](https://github.com/sieblyio/bitget-api) | `BITGET_API_KEY`, `BITGET_API_SECRET`, `BITGET_API_PASSPHRASE` |

## Development

```sh
npm ci
npm run typecheck
npm run build
npm test
npm run verify:package
```

Tests block external TCP and run the installed transport protocols against mocked SDK calls. Wire-level tests inspect SDK-generated headers and order bodies for all ten venues. Package verification installs both a packed archive and the local Git HEAD into temporary projects.

`npm run test:live` is a separate opt-in public network probe. It starts fresh, keyless dry-run children for both transports and exercises each exchange. Venue availability and regional restrictions can affect the outcome.

MIT licensed.
