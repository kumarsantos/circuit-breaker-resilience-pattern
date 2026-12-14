# nest-kafka

A NestJS microservices playground managed as an [Nx](https://nx.dev) monorepo, fronted by a [Kong](https://konghq.com) API gateway running in Docker.

The current setup has one backend service, `user-service` (NestJS, port `3000`), exposed through **Kong** on port `8000`. Kong is configured **DB-less / declarative** from a single file, `kong/kong.yml`, mounted into the container by Docker Compose.

## Architecture

```
                                   ┌──────────────────────────────────┐
   Client                          │              Kong                │
 GET :8000/api/users ────────────▶ │  Route  /api/users               │
                                   │    └─▶ Service user-service      │
                                   │          └─▶ Upstream            │
                                   │               target :3000       │
                                   └───────────────┬──────────────────┘
                                                   │ host.docker.internal:3000
                                                   ▼
                                   ┌──────────────────────────────────┐
                                   │        user-service (NestJS)     │
                                   │  GET /api/users  →  200 JSON     │
                                   │  listens on 0.0.0.0:3000         │
                                   └──────────────────────────────────┘
```

The NestJS service runs on your machine (via `nx serve`). Kong runs in Docker and reaches the service through `host.docker.internal`, which Docker maps to the host machine.

## Projects

| Path | Type | Description |
| --- | --- | --- |
| `user-service` | NestJS app | HTTP API. Global prefix `api`, listens on `0.0.0.0:3000` (override with `PORT`). Exposes `GET /api/users`. |
| `user-service-e2e` | E2E tests | End-to-end tests for the user service. |
| `kong/` | Config | Declarative Kong config (`kong.yml`). |
| `packages/` | Placeholder | Reserved for shared Nx libraries. |

## What is Kong?

**Kong is an API gateway** — a reverse proxy that sits in front of your services and is the single entry point for clients. Instead of calling each service directly, clients call Kong, and Kong decides which upstream service should handle the request, then forwards it and returns the response.

Under the hood Kong is built on **Nginx** (via OpenResty) with a **Lua** engine, which is why it is fast and supports plugins (authentication, rate limiting, logging, CORS, transforms, etc.) without changing your services.

Common reasons to put Kong in front of services:

- **Single entry point** — clients only know the gateway, not internal service ports.
- **Routing** — map URLs (e.g. `/api/users`) to different upstream services.
- **Load balancing** — spread traffic across multiple instances of a service.
- **Cross-cutting concerns** — auth, rate limiting, TLS, logging, metrics in one place.
- **Blue/green & canaries** — shift traffic between upstream targets with weights.

## Kong concepts used here

Kong's declarative model has four nested concepts:

| Concept | Meaning | In this project |
| --- | --- | --- |
| **Route** | A rule that matches incoming requests (path, host, method). | `users-route` matches paths starting with `/api/users`. |
| **Service** | A logical backend that routes point at. | `user-service`, whose `url` is the upstream. |
| **Upstream** | A virtual hostname that groups one or more backends for load balancing. | `user-service-upstream`. |
| **Target** | A concrete backend address inside an upstream, with a weight. | `host.docker.internal:3000` weight `100`. |

Request matching flows **Route → Service → Upstream → Target**:

```
GET /api/users
  → matches Route  users-route
  → forwards to Service  user-service
  → resolves Upstream  user-service-upstream
  → picks Target  host.docker.internal:3000
```

## How this project configures Kong

Kong runs **DB-less**: there is no database. `KONG_DATABASE=off` tells Kong to read its entire configuration from the file given by `KONG_DECLARATIVE_CONFIG` at startup.

`docker-compose.yml`:

```yaml
services:
  kong:
    image: kong:3.8
    container_name: kong
    restart: unless-stopped
    environment:
      KONG_DATABASE: 'off'
      KONG_DECLARATIVE_CONFIG: /kong/declarative/kong.yml
      KONG_PROXY_ACCESS_LOG: /dev/stdout
      KONG_ADMIN_ACCESS_LOG: /dev/stdout
      KONG_PROXY_ERROR_LOG: /dev/stderr
      KONG_ADMIN_ERROR_LOG: /dev/stderr
      KONG_ADMIN_LISTEN: 0.0.0.0:8001
    ports:
      - '8000:8000'   # proxy (client traffic)
      - '8001:8001'   # admin API
    volumes:
      - ./kong/kong.yml:/kong/declarative/kong.yml
```

`kong/kong.yml`:

```yaml
_format_version: '3.0'

upstreams:
  - name: user-service-upstream
    targets:
      - target: host.docker.internal:3000
        weight: 100

services:
  - name: user-service
    url: http://user-service-upstream
    routes:
      - name: users-route
        paths:
          - /api/users
        strip_path: false
```

### Line-by-line

- **`_format_version: '3.0'`** — version of Kong's declarative config format.
- **`upstreams[].name: user-service-upstream`** — a virtual backend name you can point a service at. Using an upstream (instead of a raw `url`) lets you add multiple targets and weights for load balancing later.
- **`targets[].target: host.docker.internal:3000`** — the actual address Kong connects to. `host.docker.internal` is how a container reaches the host machine (where `user-service` runs). `weight: 100` is its share of traffic; with two targets you could use e.g. `100/100` for even split.
- **`services[].url: http://user-service-upstream`** — the service forwards to the upstream. Kong resolves the upstream name, not a fixed IP.
- **`routes[].paths: [/api/users]`** — path **prefix** matching. `/api/users` also matches `/api/users/123`.
- **`strip_path: false`** — when a request is proxied, keep the original path. With `false`, Kong sends `/api/users` to the service. With `true`, Kong would strip the matched prefix and send `/`, which would **404** because the service expects `/api/users`.

### Ports

| Port | Purpose | Example |
| --- | --- | --- |
| `8000` | **Proxy** — the port clients call. | `http://localhost:8000/api/users` |
| `8001` | **Admin API** — inspect/manage Kong itself. | `http://localhost:8001/services` |

> Calling the proxied path on `8001` returns `404` on purpose — the admin port is not the data path. Use `8000` for application traffic.

## How the request flows

1. The client calls `http://localhost:8000/api/users`.
2. Docker publishes `8000` on the host to Kong's proxy port.
3. Kong matches the request path against routes and selects `users-route`.
4. The route's service (`user-service`) resolves to the upstream `user-service-upstream`.
5. Kong picks a healthy target (`host.docker.internal:3000`) and forwards `GET /api/users`.
6. `user-service` responds; Kong streams the response back to the client.

If step 5 cannot connect (service down or wrong host mapping), Kong returns **502 Bad Gateway** with *"An invalid response was received from the upstream server."*

## Getting started

### Prerequisites

- Node.js 20+ (see `package.json` / `@types/node`)
- npm (workspace uses `npm@11`)
- Docker + Docker Compose

### 1. Install dependencies

```sh
npm install
```

### 2. Start the user service (on the host)

```sh
npx nx serve user-service
```

It listens on `http://localhost:3000` with the global prefix `api`, so the endpoint is `http://localhost:3000/api/users`. Verify directly:

```sh
curl http://localhost:3000/api/users
# {"succes":true,"message":"Users fetched successfully","servedByPort":"3000"}
```

`servedByPort` echoes `process.env.PORT`, so you can tell which instance answered. This is what makes the load-balancing demo visible later.

> The service calls `app.listen(port, '0.0.0.0')` so it accepts connections from outside its own process (needed for Kong to reach it).

### 3. Start Kong

```sh
docker compose up -d
```

Kong loads `kong/kong.yml` and is healthy when:

```sh
docker compose ps
# kong ... Up (healthy)  0.0.0.0:8000-8001->8000-8001/tcp
```

### 4. Call the service through the gateway

```sh
curl http://localhost:8000/api/users
# {"succes":true,"message":"Users fetched successfully","servedByPort":"3000"}
```

Same response as the direct call, but now routed through Kong. If you are running two instances (see [Running two instances and load balancing](#running-two-instances-and-load-balancing)), `servedByPort` will alternate between `3000` and `3001`.

### 5. Inspect Kong via the Admin API

```sh
curl -s http://localhost:8001/services
curl -s http://localhost:8001/routes
curl -s http://localhost:8001/upstreams
curl -s http://localhost:8001/upstreams/user-service-upstream/targets
```

### 6. Apply config changes

DB-less Kong reads the config at startup. After editing `kong/kong.yml`, reload it:

```sh
docker compose restart kong
# or, for a clean container:
docker compose up -d --force-recreate kong
```

## Extending Kong

### Add another route to the same service

```yaml
routes:
  - name: users-route
    paths: [/api/users]
    strip_path: false
  - name: users-legacy-route
    paths: [/api/v1/users]
    strip_path: false
```

### Add a new service

```yaml
services:
  - name: user-service
    url: http://user-service-upstream
    routes:
      - name: users-route
        paths: [/api/users]
        strip_path: false
  - name: orders-service
    url: http://host.docker.internal:3002
    routes:
      - name: orders-route
        paths: [/api/orders]
        strip_path: false
```

## Running two instances and load balancing

Load balancing means spreading incoming traffic across **multiple copies of the same stateless service** so a single process is not a bottleneck. Kong does this at the gateway: the upstream holds several targets (instances), and Kong distributes requests across them.

Here we run two copies of `user-service` on ports `3000` and `3001`, register both as targets, and watch `servedByPort` alternate.

### 1. Build the service once

```sh
npx nx build user-service
```

- `npx nx build user-service` compiles the TypeScript and emits a runnable bundle to `user-service/dist/main.js`.
- You build once and then start as many processes from that same `main.js` as you want. (`nx serve` rebuilds and runs; `node dist/main.js` runs a prebuilt bundle.)

### 2. Start instance A on port 3000

```sh
PORT=3000 node user-service/dist/main.js
```

Each part of the command:

- **`PORT=3000`** — sets the `PORT` environment variable **for this process only**. `main.ts` reads `process.env.PORT` and falls back to `3000` when unset.
- **`node`** — runs the file with the Node.js runtime (no Nx, no rebuild — just the compiled output).
- **`user-service/dist/main.js`** — the webpack-built entry point; it contains the same bootstrap logic as `src/main.ts`.
- Inside the app, `app.listen(port, '0.0.0.0')` binds to all interfaces, so Kong (in Docker) can reach the process on the host.

### 3. Start instance B on port 3001

In a **second terminal**:

```sh
PORT=3001 node user-service/dist/main.js
```

- Same code, same build — the only difference is `PORT`, which makes it a **separate, independent process** listening on `3001`.
- Now `http://localhost:3000/api/users` and `http://localhost:3001/api/users` are two interchangeable backends.

> You can mix run modes too: e.g. `npx nx serve user-service` for the first (watch mode, port `3000`) and `PORT=3001 node user-service/dist/main.js` for the second. `PORT=3001 npx nx serve user-service` also works — it rebuilds then runs on `3001`.

### 4. Register both instances as Kong targets

`kong/kong.yml`:

```yaml
upstreams:
  - name: user-service-upstream
    targets:
      - target: host.docker.internal:3000
        weight: 100
      - target: host.docker.internal:3001
        weight: 100
```

- **`name: user-service-upstream`** — the virtual backend that the `user-service` Kong service points at; clients never see this name.
- **`target: host.docker.internal:3000`** — one concrete instance. `host.docker.internal` is how a container addresses the host machine; `3000` is instance A's port.
- **`target: host.docker.internal:3001`** — instance B.
- **`weight: 100`** — each target's share of traffic. Weights are **relative**, so `100` and `100` means a 50/50 split. `100` and `300` would mean 25% / 75%.

### 5. Reload Kong with the new config

```sh
docker compose up -d --force-recreate kong
```

- Kong is DB-less, so it reads `kong/kong.yml` only at startup. Recreating the container applies the new upstream targets. (`docker compose restart kong` also works.)

### 6. Observe the load balancing

```sh
for i in 1 2 3 4 5 6; do
  curl -s http://localhost:8000/api/users; echo
done
```

Example output:

```
{"succes":true,"message":"Users fetched successfully","servedByPort":"3001"}
{"succes":true,"message":"Users fetched successfully","servedByPort":"3000"}
{"succes":true,"message":"Users fetched successfully","servedByPort":"3001"}
{"succes":true,"message":"Users fetched successfully","servedByPort":"3000"}
{"succes":true,"message":"Users fetched successfully","servedByPort":"3001"}
{"succes":true,"message":"Users fetched successfully","servedByPort":"3000"}
```

- Every request hits the single public URL `http://localhost:8000/api/users`.
- Kong round-robins across the healthy targets, so `servedByPort` alternates — proof that traffic is being distributed.
- Because the service is **stateless**, either instance can answer any request, which is what makes horizontal scaling safe.

### Why it matters

- **Horizontal scaling** — add more targets (and more `PORT`s) to handle more traffic.
- **Zero-downtime deploys** — bring up a new instance, add it as a target, drain the old one.
- **Weighted rollouts** — send a small percentage to a new version via weights.
- **Health** — a target that dies still receives traffic unless you remove it or configure health checks, which shows up as intermittent `502`s.

## Troubleshooting

### `error parsing declarative config file ...: Is a directory`

The bind mount at `./kong/kong.yml` points to a **directory**, not a file. Make sure `kong/kong.yml` is a regular file (this project previously had an empty directory with that name and the real config in a misspelled `kong/long.yml`).

```sh
file kong/kong.yml   # must say "ASCII text" / "JSON text", not "directory"
```

### `502` / `An invalid response was received from the upstream server`

Kong reached the routing layer but could not get a valid response from the backend. Check the logs:

```sh
docker compose logs --tail=50 kong
```

Look for:

```
connect() failed (111: Connection refused) while connecting to upstream ... 172.17.0.1:3000
```

Common causes and fixes:

- **`host.docker.internal` resolves to the wrong IP.** On Docker Desktop (macOS/Windows) Docker injects `host.docker.internal` automatically. Do **not** override it with:

  ```yaml
  extra_hosts:
    - 'host.docker.internal:host-gateway'
  ```

  That maps it to the *default* bridge gateway (e.g. `172.17.0.1`), which is unreachable from the container's compose network (e.g. `172.24.0.0/16`), producing `Connection refused`. Remove the override. On **Linux**, where Docker Desktop's magic DNS is unavailable, the `host-gateway` mapping is the correct approach.

  Verify what the container sees:

  ```sh
  docker compose exec kong cat /etc/hosts
  docker compose exec kong getent hosts host.docker.internal
  ```

- **The service is not running** or listens only on `127.0.0.1`. Start it (`npx nx serve user-service`) and bind to `0.0.0.0`.
- **Wrong port** in `kong/kong.yml` (must match the service's `PORT`, default `3000`).
- **Dead load-balancing target** — remove targets for instances that are not running.

### `404` when opening the proxied path on `:8001`

Expected. `8001` is the Admin API. Use `:8000` for application traffic.

### `strip_path: true` causes `404`

With `strip_path: true`, Kong removes the matched prefix before proxying, so `user-service` receives `/` instead of `/api/users`. Keep it `false` for this service.

## Common commands

```sh
# NestJS service
npx nx serve user-service         # run (watch mode, port 3000)
npx nx build user-service         # build to user-service/dist/main.js
PORT=3000 node user-service/dist/main.js   # run built instance A
PORT=3001 node user-service/dist/main.js   # run built instance B
npx nx typecheck user-service     # type check
npx nx test user-service          # unit tests
npx nx graph                      # visualize the project graph

# Kong
docker compose up -d              # start Kong
docker compose ps                 # status/health
docker compose logs -f kong       # follow logs
docker compose restart kong       # reload declarative config
docker compose down               # stop and remove Kong
```

## Configuration reference

| Setting | Value | Where |
| --- | --- | --- |
| Service port | `process.env.PORT` or `3000` | `user-service/src/main.ts` |
| Service bind host | `0.0.0.0` | `user-service/src/main.ts` |
| Route prefix | `api` | `user-service/src/main.ts` |
| Public endpoint | `GET /api/users` | `user-service/src/app/app.controller.ts` |
| Kong proxy port | `8000` | `docker-compose.yml` |
| Kong admin port | `8001` | `docker-compose.yml` |
| Kong mode | DB-less (`KONG_DATABASE=off`) | `docker-compose.yml` |
| Declarative config | `kong/kong.yml` | `docker-compose.yml` volume |
| Route path | `/api/users` | `kong/kong.yml` |
| Upstream targets | `host.docker.internal:3000`, `host.docker.internal:3001` | `kong/kong.yml` |
| Target weights | `100` and `100` (50/50) | `kong/kong.yml` |
| Built entry point | `user-service/dist/main.js` | `npx nx build user-service` |
| `strip_path` | `false` | `kong/kong.yml` |

## Tech stack

- [Nx](https://nx.dev) monorepo tooling
- [NestJS](https://nestjs.com) 12
- [Kong](https://konghq.com) 3.8 API gateway (DB-less, declarative config)
- Docker + Docker Compose
- Jest for unit/e2e tests

## Notes and limitations

- The Kong config is declarative and reloaded only on restart; in DB-less mode there is no runtime persistence of config changes.
- `user-service` is a stub: `GET /api/users` returns a static success payload that includes `servedByPort` (echoing `process.env.PORT`) so load balancing is observable. `succes` is a typo in the controller.
- Both instances run the exact same `user-service/dist/main.js`; only `PORT` differs. Run `npx nx build user-service` again after code changes before restarting them.
- `user-service-e2e` still contains the default scaffold spec (`GET /api` → `Hello API`), which does not match the current controller.
- An earlier `product-service` CQRS/Kafka iteration was removed from the tree; the repo name `nest-kafka` is historical.
- `api-testing.http` still references the old `/product` endpoints and needs updating for `/api/users`.
