# nest-kafka

A NestJS + [Nx](https://nx.dev) monorepo playground demonstrating **resilience patterns** between two services:

- **`payment`** — a downstream service that can be toggled healthy/unhealthy.
- **`gateway`** — calls `payment` through a **circuit breaker** implemented with [`opossum`](https://github.com/nodeshift/opossum), with **retry + exponential backoff**, a **timeout**, and a **fallback**.

The goal is to show how a caller stays responsive when a dependency is slow or failing, instead of piling up requests until it dies too.

## Architecture

```
   Client
   POST /api/order/process
        │
        ▼
   ┌───────────────────────┐        ┌──────────────────────────┐
   │ gateway (:3000)       │        │ payment (:3001)          │
   │                       │  HTTP  │                          │
   │ AppService.checkout() │ ─────▶ │ POST /api/payment/process│
   │   └ CircuitBreaker    │        │ GET  /api/payment/toggle │
   │       ├ retry/backoff │ ◀───── │ (simulate up/down)       │
   │       ├ timeout       │        └──────────────────────────┘
   │       └ fallback      │
   └───────────────────────┘
```

`gateway` wraps every call to `payment` in an opossum `CircuitBreaker`. When `payment` starts failing, the breaker **opens**, calls stop going out, and the **fallback** response is returned immediately. After a reset window the breaker **half-opens** to probe recovery, then **closes** once calls succeed again.

## Projects

| Path | Type | Description |
| --- | --- | --- |
| `apps/gateway` | NestJS app | Order API that protects calls to `payment` with a circuit breaker. Prefix `api`, port `3000`. |
| `apps/payment` | NestJS app | Payment API with a toggle to simulate outages. Prefix `api`, port `3001`. |
| `apps/gateway-e2e` | E2E tests | End-to-end tests for the gateway. |
| `apps/payment-e2e` | E2E tests | End-to-end tests for the payment service. |
| `packages/` | Placeholder | Reserved for shared Nx libraries. |

## Resilience patterns used

### 1. Circuit breaker (opossum)

A circuit breaker is a state machine around a call to a dependency:

```
                 failures >= errorThresholdPercentage
    ┌────────┐  ───────────────────────────────────▶  ┌──────┐
    │ CLOSED │                                        │ OPEN │
    └────────┘  ◀───────────────────────────────────  └──────┘
        ▲                success while probing             │
        │                                                   │ resetTimeout
        │             ┌───────────┐                         │
        └──────────── │ HALF_OPEN │ ◀───────────────────────┘
                      └───────────┘     probe request
```

- **CLOSED** — normal: requests flow through to `payment`.
- **OPEN** — too many failures: requests are **blocked** and the fallback runs immediately (fail fast, no waiting).
- **HALF_OPEN** — after `resetTimeout`, a probe request is allowed. Success → **CLOSED**; failure → **OPEN** again.

### 2. Retry with exponential backoff + jitter

Transient failures (network errors, 5xx) are retried. Each wait is `delay * 2 + jitter`, so retries spread out instead of hammering the dependency:

| Attempt | Delay (approx.) |
| --- | --- |
| 1 | 1000ms |
| 2 | 2000ms (+ jitter) |
| 3 | 4000ms (+ jitter) |

Client errors (**4xx**) are **not** retried — retrying a bad request will not help.

### 3. Timeout

The breaker treats any call taking longer than `timeout` (3000ms) as a failure, so a hung dependency cannot block the caller forever.

### 4. Fallback (graceful degradation)

When the circuit is open (or a call fails), the caller gets a safe response instead of an error:

```json
{
  "status": "fallback_active",
  "message": "Payment System is currently busy",
  "amount": 100
}
```

## How opossum is wired

The implementation lives in `apps/gateway/src/app/app.service.ts`.

### Import

```ts
import CircuitBreaker = require('opossum');
```

> `@types/opossum` uses a CommonJS `export = CircuitBreaker`. Under `module: nodenext` without `esModuleInterop`, `import * as CircuitBreaker` creates a namespace that cannot be constructed (TS2351). Use the `import = require(...)` form (or enable `esModuleInterop` and use a default import).

### Breaker options

```ts
const options: CircuitBreaker.Options = {
  timeout: 3000,                  // a call slower than 3s counts as a failure
  errorThresholdPercentage: 50,   // open the circuit at 50% failures
  resetTimeout: 10000,            // wait 10s before probing (HALF_OPEN)
};
this.breaker = new CircuitBreaker(paymentAction, options);
```

| Option | Value | Meaning |
| --- | --- | --- |
| `timeout` | `3000` ms | Max time a protected call may take before it is treated as failed. |
| `errorThresholdPercentage` | `50` | Failure rate that trips the circuit open. |
| `resetTimeout` | `10000` ms | How long the circuit stays OPEN before allowing a probe. |

### Fallback + events

```ts
this.breaker.fallback((amount: number) => ({
  status: 'fallback_active',
  message: 'Payment System is currently busy',
  amount,
}));

this.breaker.on('open', () => this.logger.error('... OPEN(Blocked)'));
this.breaker.on('close', () => this.logger.log('... CLOSED(Normal)'));
this.breaker.on('halfOpen', () => this.logger.warn('... HALF_OPEN(Testing)'));
```

### Retry helper

```ts
private async executeWithRetry(fn, retries, delay) {
  try {
    const response = await fn();
    return response.data;
  } catch (error) {
    if (axios.isAxiosError(error) && error.response &&
        error.request.status >= 400 && error.request.status < 500) {
      throw error; // do not retry 4xx
    }
    if (retries <= 0) throw error;

    const jitter = Math.random() * 200;
    const nextDelay = delay * 2 + jitter;
    await new Promise((res) => setTimeout(res, nextDelay));
    return this.executeWithRetry(fn, retries - 1, nextDelay);
  }
}
```

### Entry point

```ts
async checkout(amount: number) {
  return this.breaker.fire(amount); // fallback runs if the circuit is open
}
```

## API

### Gateway (`:3000`)

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/order/process` | Body `{ "amount": number }`. Goes through the circuit breaker. |

### Payment (`:3001`)

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/payment/process` | Body `{ "amount": number }`. Returns a success payload, or `500` when health is `false`. |
| `GET` | `/api/payment/toggle?status=true\|false` | Set payment health to simulate an outage or recovery. |

## Getting started

### Prerequisites

- Node.js 20+ (see `package.json` / `@types/node`)
- npm (workspace uses `npm@11`)

### 1. Install dependencies

```sh
npm install
```

### 2. Start the payment service

```sh
npx nx serve payment
```

Listens on `http://localhost:3001` with the global prefix `api`.

### 3. Start the gateway

In a second terminal:

```sh
npx nx serve gateway
```

Listens on `http://localhost:3000` with the global prefix `api`.

### 4. Happy path

```sh
curl -X POST http://localhost:3000/api/order/process \
  -H 'Content-Type: application/json' \
  -d '{"amount":100}'
# {"status":"success","transactionId":"TXN-90223","amount":100}
```

### 5. Simulate an outage

Turn the payment service unhealthy:

```sh
curl "http://localhost:3001/api/payment/toggle?status=false"
# {"status":"Payment service health is set to false"}
```

Now call the gateway several times:

```sh
for i in 1 2 3 4 5; do
  curl -s -X POST http://localhost:3000/api/order/process \
    -H 'Content-Type: application/json' -d "{\"amount\":$i}"; echo
done
```

The first calls hit the failing service; once the failure threshold is crossed the circuit **opens** and every call returns the **fallback** without hitting `payment`:

```json
{"status":"fallback_active","message":"Payment System is currently busy","amount":1}
{"status":"fallback_active","message":"Payment System is currently busy","amount":2}
...
```

### 6. Recover

Restore payment health:

```sh
curl "http://localhost:3001/api/payment/toggle?status=true"
```

Wait longer than `resetTimeout` (10s) so the breaker moves to HALF_OPEN, then call again:

```sh
sleep 11
curl -s -X POST http://localhost:3000/api/order/process \
  -H 'Content-Type: application/json' -d '{"amount":777}'
# {"status":"success","transactionId":"TXN-55343","amount":777}
```

The probe succeeds, the circuit **closes**, and normal traffic resumes.

## Demo cheat sheet

```sh
# healthy
curl -X POST localhost:3000/api/order/process -H 'Content-Type: application/json' -d '{"amount":100}'

# break the dependency
curl "localhost:3001/api/payment/toggle?status=false"

# trip the breaker (repeat a few times)
for i in 1 2 3; do curl -s -X POST localhost:3000/api/order/process -H 'Content-Type: application/json' -d "{\"amount\":$i}"; echo; done

# heal and wait out the reset window
curl "localhost:3001/api/payment/toggle?status=true"
sleep 11

# probe / recover
curl -X POST localhost:3000/api/order/process -H 'Content-Type: application/json' -d '{"amount":100}'
```

## Configuration reference

| Setting | Value | Where |
| --- | --- | --- |
| Gateway port | `process.env.PORT` or `3000` | `apps/gateway/src/main.ts` |
| Payment port | `process.env.PORT` or `3001` | `apps/payment/src/main.ts` |
| Route prefix | `api` | both `main.ts` files |
| Payment URL | `http://localhost:3001/api/payment/process` | `apps/gateway/src/app/app.service.ts` |
| Breaker timeout | `3000` ms | `apps/gateway/src/app/app.service.ts` |
| Error threshold | `50` % | `apps/gateway/src/app/app.service.ts` |
| Reset timeout | `10000` ms | `apps/gateway/src/app/app.service.ts` |
| Retry attempts | `3` | `apps/gateway/src/app/app.service.ts` |
| Initial retry delay | `1000` ms | `apps/gateway/src/app/app.service.ts` |
| Jitter | up to `200` ms | `apps/gateway/src/app/app.service.ts` |

## Common commands

```sh
npx nx serve payment        # run payment on :3001
npx nx serve gateway        # run gateway on :3000
npx nx build gateway        # production build
npx nx build payment        # production build
npx nx typecheck gateway    # type check
npx nx test gateway         # unit tests
npx nx graph                # visualize the project graph
```

## Troubleshooting

- **`ECONNREFUSED` from the gateway** — the payment service is not running on `:3001`. Start it with `npx nx serve payment`.
- **Calls keep returning the fallback after fixing payment** — the circuit is still OPEN. Wait `resetTimeout` (10s) so it half-opens, or restart the gateway.
- **Port already in use** — another process holds `3000`/`3001`. Stop it or run with `PORT=... npx nx serve <app>`.
- **TS2351 "This expression is not constructable"** — use `import CircuitBreaker = require('opossum')` (or enable `esModuleInterop` and use a default import).
- **One failing call takes ~3s even with retries configured** — the breaker `timeout` (3s) is shorter than the full retry budget (~1s + 2s + 4s). The timeout fires first and counts as a failure, which trips the breaker faster. Tune `timeout`/retry delays together if you want retries to finish before the breaker times out.

## Tech stack

- [Nx](https://nx.dev) monorepo tooling
- [NestJS](https://nestjs.com) 12
- [`opossum`](https://github.com/nodeshift/opossum) 10 circuit breaker + [`@types/opossum`](https://www.npmjs.com/package/@types/opossum)
- [`axios`](https://axios-http.com) HTTP client
- Jest for unit/e2e tests

## Notes and limitations

- `payment` keeps its health flag in memory, so toggling it affects only that running process (and resets on restart).
- `gateway` uses a single breaker around the payment call; there is no per-endpoint bulkhead or rate limiting here.
- The retry helper checks `error.request.status` for 4xx detection; `error.response?.status` is the more reliable field. Keep this in mind if you extend the error handling.
- The e2e specs are still the default Nx scaffold (`GET /api` → `Hello API`) and do not exercise the circuit breaker yet.
