# nest-kafka

A NestJS + Redis microservices playground, managed as an [Nx](https://nx.dev) monorepo. The current `product-service` demonstrates three common backend patterns:

- **Cache-aside** reads (check cache → fall back to the store → populate cache).
- **Write-through** updates (write to the store and cache together).
- **Fixed-window rate limiting** backed by Redis.

## Architecture

```
┌──────────────┐  GET /api/product/:id        ┌──────────────────┐
│   Client     │ ───────────────────────────▶ │  product-service  │
└──────────────┘                              │   (HTTP, :3000)   │
                                              └────────┬─────────┘
                                                       │
                                      ┌────────────────┴────────────────┐
                                      │                                 │
                               Rate limit check                  Cache lookup
                          (INCR rate_limit:<ip>)            (product:<id>)
                                      │                                 │
                                      └────────────────┬────────────────┘
                                                       ▼
                                              ┌──────────────────┐
                                              │      Redis       │
                                              │     (:6379)      │
                                              └────────┬─────────┘
                                                       │ cache miss
                                                       ▼
                                              ┌──────────────────┐
                                              │   fake.db.ts     │
                                              │ (in-memory data) │
                                              └──────────────────┘
```

### Projects

| Project | Type | Description |
| --- | --- | --- |
| `product-service` | NestJS HTTP app | Product API with Redis cache-aside reads, write-through updates, and per-IP rate limiting. Runs on port `3000` (override with `PORT`). |
| `product-service-e2e` | E2E tests | End-to-end tests for the product service. |

## Current implementation

All code lives in `product-service/src`:

- **`main.ts`** — boots an HTTP app with the global prefix `api` on port `3000` (override with `PORT`).
- **`app/app.controller.ts`** — exposes `GET /api/product/:id` (read) and `GET /api/product/:id/:price` (update). The whole `product` controller is protected with `@UseGuards(RateLimitGuard)`.
- **`app/app.service.ts`** — implements the caching patterns using an in-memory `fake.db.ts` as the source of truth.
- **`app/app.module.ts`** — registers a global `CacheModule` backed by Redis (`localhost:6379`, default TTL `60s`) and provides `AppService`, `RedisService`, and `RateLimitGuard`.
- **`redis/redis.service.ts`** — creates a native `redis` client (`REDIS_URL` or `redis://localhost:6379`), connects on module init, and closes on module destroy. Used by the rate limiter.
- **`guards/rate-limit.guard.ts`** — fixed-window rate limiter backed by Redis (see below).

## Caching patterns

### Cache-aside (read)

Implemented in `getProduct(id)`:

1. Look up `product:${id}` in Redis.
2. On a **hit**, return the cached value.
3. On a **miss**, read the product from the "database" (`fake.db.ts`), write it to Redis, then return it.

```sh
curl http://localhost:3000/api/product/1
# first call  -> "Cache Miss" then data returned and cached
# second call -> "Cache Hit"  then data returned from Redis
```

### Write-through (update)

Implemented in `updateProduct(id, price)`:

1. Update the product in the "database" (`fake.db.ts`).
2. Write the updated product to Redis in the same operation, so the cache never serves stale data.

```sh
curl http://localhost:3000/api/product/1/6000
# updates price in the fake DB and immediately refreshes the "product:1" cache entry
```

> Cache keys use the `product:<id>` format and entries expire after the 60s TTL.

## Rate limiting

Implemented in `product-service/src/guards/rate-limit.guard.ts`: a **fixed-window** limiter using Redis.

- **Key:** `rate_limit:<ip>` (keyed by the client IP from the request).
- **Algorithm:** `INCR` the key on every request; when the counter is `1` (first request in the window) set `EXPIRE` to `60` seconds.
- **Limit:** more than **5 requests per 60 seconds** per IP.
- **Response:** the 6th request within the window throws `429 Too Many Requests` with the message `Too many requests. Try again later.`

```ts
const currentRequest = await this.redisService.client.incr(key);
if (currentRequest === 1) {
  await this.redisService.client.expire(key, 60);
}
if (currentRequest > 5) {
  throw new HttpException('Too many requests. Try again later.', HttpStatus.TOO_MANY_REQUESTS);
}
```

Try it:

```sh
for i in 1 2 3 4 5 6; do
  curl -s -o /dev/null -w "%{http_code}\n" http://localhost:3000/api/product/1
done
# 200 200 200 200 200 429
```

> The window is tracked in Redis, so the counter survives app restarts and is shared across instances. Wait ~60s (or `redis-cli DEL rate_limit:<ip>`) to reset a client's counter.

## Tech stack

- [Nx](https://nx.dev) 24 monorepo tooling
- [NestJS](https://nestjs.com) 12
- [Redis](https://redis.io) 7 with `@nestjs/cache-manager` + `cache-manager-redis-store`, plus the native `redis` client for rate limiting
- Jest for unit/e2e tests

## Prerequisites

- Node.js (see `package.json` / `@types/node`; Node 20+ recommended)
- npm (workspace uses `npm@11`)
- Docker (for Redis)

## Getting started

### 1. Install dependencies

```sh
npm install
```

### 2. Start Redis

```sh
docker compose up -d
```

This launches Redis on `localhost:6379` (persistent volume `redis_data`).

### 3. Run the product service

```sh
npx nx serve product-service
```

The API is available at `http://localhost:3000/api`.

### 4. Try the endpoints

```sh
# Cache-aside: first call is a miss, subsequent calls are hits
curl http://localhost:3000/api/product/1
curl http://localhost:3000/api/product/1

# Write-through: updates the store and refreshes the cache entry
curl http://localhost:3000/api/product/1/6000
```

Then run the rate-limit loop above to see the `429` after 5 requests.

## Common commands

```sh
npx nx serve product-service   # run the service in watch mode
npx nx build product-service   # production build
npx nx test product-service    # unit tests
npx nx graph                   # visualize the project graph
npx nx affected -t lint test build
```

## Configuration

Service settings are currently hardcoded:

- **Redis:** `REDIS_URL` or `redis://localhost:6379` for the rate-limiter client; `localhost:6379` for the cache store.
- **Cache TTL:** `60s` (see `product-service/src/app/app.module.ts`).
- **Rate limit:** `5` requests per `60s` window (see `product-service/src/guards/rate-limit.guard.ts`).
- **Port:** `process.env.PORT` or `3000`.
- **Global route prefix:** `api`.

## Stopping services

```sh
docker compose down
```
