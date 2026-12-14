# nest-kafka

A NestJS playground managed as an [Nx](https://nx.dev) monorepo, demonstrating how to read secrets from a [HashiCorp Vault](https://developer.hashicorp.com/vault) server at runtime instead of hardcoding them in code or `.env` files.

The `api-app` service fetches a `DATABASE_URL` secret from Vault on startup and exposes it through `GET /api/db-config`. Vault runs in Docker and is started with Docker Compose.

## Architecture

```
   api-app (NestJS)                Vault (Docker, dev mode)
   :3000 (or PORT)                 :8200
   ┌───────────────────┐           ┌──────────────────────────┐
   │ VaultService      │  HTTP +   │ KV v2 mount: secret      │
   │  onModuleInit()   │─ token ──▶│ path: secret/data/config │
   │  reads + caches   │           │ field: DATABASE_URL      │
   └─────────┬─────────┘           └──────────────────────────┘
             │
             ▼
   GET /api/db-config → { dbUrl }
```

1. `api-app` boots and instantiates `VaultService`.
2. `onModuleInit()` calls `vault.read('secret/data/secret/data/config')` against `http://localhost:8200` using a token.
3. Vault returns `{ data: { data: { DATABASE_URL } } }`, which is cached in memory.
4. `GET /api/db-config` returns the cached `dbUrl` without calling Vault again.

## Projects

| Path | Type | Description |
| --- | --- | --- |
| `api-app` | NestJS app | Reads a secret from Vault on boot and serves `GET /api/db-config`. Port `3000` by default (override with `PORT`). |
| `api-app-e2e` | E2E tests | End-to-end tests for `api-app`. |
| `docker-compose.yml` | Infra | Defines the Vault container. |
| `packages/` | Placeholder | Reserved for shared Nx libraries. |

## What is Vault?

**HashiCorp Vault** is a secrets management server. Instead of hardcoding database URLs, API keys, and tokens in code or `.env` files, applications ask Vault for them at runtime. Vault centralizes storage, access control, auditing, and rotation.

Vault stores secrets in **secrets engines**. This project uses the **KV v2** (key/value version 2) engine mounted at `secret`, where each secret is a path (e.g. `config`) holding key/value pairs (e.g. `DATABASE_URL=...`).

### Dev mode

The container runs with `server -dev`:

- Self-initializes and auto-unseals — no setup ceremony.
- Stores data **in memory**, so secrets are lost on restart (fine for a demo, never for production).
- Uses a fixed root token for authentication (also dev only).

## Required tools

| Tool | Why |
| --- | --- |
| Docker + Docker Compose | Runs the Vault container. |
| `curl` | Seed/read secrets through the Vault HTTP API. |
| Vault CLI (optional) | Same as `curl`, via `vault kv put` / `vault kv get`. It is bundled inside the container. |
| Node.js 20+ / npm | Runs the NestJS app. The [`node-vault`](https://www.npmjs.com/package/node-vault) client is already a dependency. |
| A browser (optional) | Vault ships a web UI at `http://localhost:8200`. |

## Vault container setup

Vault is defined in `docker-compose.yml`:

```yaml
  vault:
    image: hashicorp/vault:latest
    container_name: vault-dev
    restart: unless-stopped
    command: server -dev
    cap_add:
      - IPC_LOCK
    environment:
      VAULT_DEV_ROOT_TOKEN_ID: my-super-secret-token
      VAULT_DEV_LISTEN_ADDRESS: 0.0.0.0:8200
    ports:
      - '8200:8200'
```

What each line does:

- **`image: hashicorp/vault:latest`** — the official Vault image.
- **`command: server -dev`** — starts Vault in **dev mode**: self-initialized, auto-unsealed, in-memory storage.
- **`cap_add: [IPC_LOCK]`** — lets Vault lock memory so secrets are not swapped to disk.
- **`VAULT_DEV_ROOT_TOKEN_ID`** — a fixed root token (`my-super-secret-token`) used to authenticate. Dev only.
- **`VAULT_DEV_LISTEN_ADDRESS`** — binds Vault's API to all interfaces so the host can reach it.
- **`ports: 8200:8200`** — exposes the Vault API/UI on `http://localhost:8200`.

Or without Compose:

```sh
docker run -d --name vault-dev \
  --cap-add=IPC_LOCK \
  -e VAULT_DEV_ROOT_TOKEN_ID=my-super-secret-token \
  -e VAULT_DEV_LISTEN_ADDRESS=0.0.0.0:8200 \
  -p 8200:8200 \
  hashicorp/vault server -dev
```

> If a manually-started `vault-dev` container already exists, remove it first (`docker rm -f vault-dev`) so Compose can manage it.

## Getting started

### 1. Install dependencies

```sh
npm install
```

### 2. Start Vault

```sh
docker compose up -d vault
docker compose ps vault
# vault-dev ... Up ... 0.0.0.0:8200->8200/tcp
```

Check the health endpoint:

```sh
curl -s http://localhost:8200/v1/sys/health
# {"initialized":true,"sealed":false,...}
```

- `initialized: true` — Vault has been set up.
- `sealed: false` — Vault is unlocked and ready to serve secrets.

Open the UI at `http://localhost:8200` and sign in with the root token `my-super-secret-token`.

### 3. Seed the secret

The app reads the KV v2 path `secret/data/config` on the `secret` mount, which the HTTP API exposes as `/v1/secret/data/secret/data/config`. Write a `DATABASE_URL` there:

```sh
curl -s -X POST \
  -H "X-Vault-Token: my-super-secret-token" \
  -H "Content-Type: application/json" \
  -d '{"data":{"DATABASE_URL":"postgresql://postgres:admin@localhost:5432/your_database"}}' \
  http://localhost:8200/v1/secret/data/secret/data/config
```

Or use the Vault CLI (bundled in the container):

```sh
docker compose exec \
  -e VAULT_ADDR=http://127.0.0.1:8200 \
  -e VAULT_TOKEN=my-super-secret-token \
  vault \
  vault kv put secret/secret/data/config \
  DATABASE_URL=postgresql://postgres:admin@localhost:5432/your_database
```

- **`VAULT_ADDR=http://127.0.0.1:8200`** — the CLI assumes HTTPS by default; Vault dev serves HTTP, so this avoids the `server gave HTTP response to HTTPS client` error.
- **`VAULT_TOKEN`** — authenticates the CLI.
- **`vault kv put <mount>/<path> key=value`** — for KV v2, the CLI path omits the `data/` segment that the HTTP API requires (`secret/secret/data/config` ↔ `/v1/secret/data/secret/data/config`).

Verify:

```sh
curl -s -H "X-Vault-Token: my-super-secret-token" \
  http://localhost:8200/v1/secret/data/secret/data/config
# {"data":{"data":{"DATABASE_URL":"..."},...},"mount_type":"kv"}
```

### 4. How the app reads it

`api-app/src/app/vault.service.ts`:

```ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import Vault from 'node-vault';

@Injectable()
export class VaultService implements OnModuleInit {
  private readonly vault: any;
  private dbSecret = '';

  constructor() {
    this.vault = Vault({
      apiVersion: 'v1',
      endpoint: 'http://localhost:8200',
      token: 'my-super-secret-token',
    });
  }

  async onModuleInit() {
    const response: any = await this.vault.read(
      'secret/data/secret/data/config',
    );
    this.dbSecret = response.data.data.DATABASE_URL;
  }

  getDatabaseUrl(): string {
    return this.dbSecret;
  }
}
```

- **`Vault({ endpoint, token })`** — creates a client pointed at the dev server with the root token.
- **`onModuleInit()`** — runs once when the Nest module loads, so the secret is fetched at **startup**, not per request.
- **`read('secret/data/secret/data/config')`** — reads the KV v2 secret via the API path. `response.data.data` is the KV v2 shape; the user's field is `DATABASE_URL`.

`api-app/src/app/app.controller.ts` exposes the cached value:

```ts
@Controller()
export class AppController {
  constructor(private readonly vaultService: VaultService) {}

  @Get('db-config')
  getData() {
    return {
      message: 'Reading Dynamically from Hashicorp vault at runtime',
      dbUrl: this.vaultService.getDatabaseUrl(),
    };
  }
}
```

### 5. Run and test

```sh
npx nx serve api-app
curl http://localhost:3000/api/db-config
# {"message":"Reading Dynamically from Hashicorp vault at runtime","dbUrl":"postgresql://postgres:admin@localhost:5432/your_database"}
```

If port `3000` is already in use, pick another one:

```sh
PORT=3002 npx nx serve api-app
curl http://localhost:3002/api/db-config
```

## Common commands

```sh
# api-app
npx nx serve api-app              # run (watch mode, port 3000)
PORT=3002 npx nx serve api-app    # run on another port
npx nx build api-app              # build to api-app/dist/main.js
npx nx typecheck api-app          # type check
npx nx test api-app               # unit tests

# Vault (Docker)
docker compose up -d vault        # start Vault
docker compose ps                 # status
docker compose logs -f vault      # follow logs
docker compose restart vault      # restart (wipes in-memory secrets)
docker compose down               # stop and remove containers

# Vault API
curl -s http://localhost:8200/v1/sys/health                      # health/seal status
curl -s -H "X-Vault-Token: my-super-secret-token" \
  http://localhost:8200/v1/secret/data/secret/data/config        # read the secret
```

## Configuration reference

| Setting | Value | Where |
| --- | --- | --- |
| Vault port | `8200` | `docker-compose.yml` |
| Vault mode | dev (`server -dev`, in-memory) | `docker-compose.yml` |
| Vault root token | `my-super-secret-token` | `docker-compose.yml` |
| Vault endpoint | `http://localhost:8200` | `api-app/src/app/vault.service.ts` |
| Vault secret path (API) | `secret/data/secret/data/config` | `api-app/src/app/vault.service.ts` |
| Vault secret path (CLI) | `secret/secret/data/config` | seed command |
| Vault secret field | `DATABASE_URL` | `api-app/src/app/vault.service.ts` |
| api-app port | `process.env.PORT` or `3000` | `api-app/src/main.ts` |
| Route prefix | `api` | `api-app/src/main.ts` |
| api-app endpoint | `GET /api/db-config` | `api-app/src/app/app.controller.ts` |

## Troubleshooting

- **`server gave HTTP response to HTTPS client`** — the CLI is using HTTPS. Set `VAULT_ADDR=http://127.0.0.1:8200`.
- **`403 permission denied`** — wrong or missing `X-Vault-Token` / `VAULT_TOKEN`.
- **Secret read is empty / 404** — the path is wrong. The app reads the API path `secret/data/secret/data/config` (CLI: `secret/secret/data/config`).
- **Secret disappears after restart** — dev mode uses in-memory storage. Re-run the seed command.
- **`Connection refused` from the app** — the Vault container is not running or is not on `8200`.
- **Port `8200` already in use** — another Vault or process is bound; stop it or change the published port.
- **Never use the dev root token or `-dev` mode in production** — use a real storage backend, auth methods, and least-privilege policies.

## Tech stack

- [Nx](https://nx.dev) monorepo tooling
- [NestJS](https://nestjs.com) 12
- [HashiCorp Vault](https://developer.hashicorp.com/vault) (dev server) + [`node-vault`](https://www.npmjs.com/package/node-vault) client
- Docker + Docker Compose
- Jest for unit/e2e tests

## Notes and limitations

- Vault runs in **dev mode** (`server -dev`): storage is in memory, so secrets are lost on restart and must be re-seeded. The fixed root token is for local development only.
- `api-app` reads the secret once at startup (`OnModuleInit`); changing the secret in Vault requires restarting the app to pick it up.
- The `DATABASE_URL` value is a placeholder; the app only demonstrates reading it from Vault.
- For production, use a persistent storage backend, a proper auth method (AppRole/Kubernetes/etc.), and least-privilege policies instead of the dev root token.
