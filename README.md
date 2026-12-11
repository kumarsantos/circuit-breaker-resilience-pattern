# nest-kafka

A NestJS + Kafka playground demonstrating the **CQRS** (Command Query Responsibility Segregation) pattern with the [NestJS CQRS module](https://docs.nestjs.com/recipes/cqrs), managed as an [Nx](https://nx.dev) monorepo.

Writes go through **commands**, reads go through **queries**, and the read model is kept in sync from the write model via a Kafka event. The read and write sides use separate in-memory stores (`writeDB` and `readDB`) so the separation is explicit.

## What is CQRS?

CQRS splits an application into two paths:

- **Commands (writes)** change state. A command is a plain object describing an intent (`CreateProductCommand`). It is dispatched with `CommandBus.execute()` and handled by a `@CommandHandler`.
- **Queries (reads)** return state without changing it. A query describes what to read (`GetProductsQuery`). It is dispatched with `QueryBus.execute()` and handled by a `@QueryHandler`.

The two sides exchange data through **events** rather than sharing a model. In this project the event channel is **Kafka**: after a command succeeds, the service publishes `product_created`, and a consumer projects it into the read store.

## Architecture

```
        POST /product                                  GET /product
             │                                              │
             ▼                                              ▼
     ┌───────────────┐                              ┌───────────────┐
     │  CommandBus   │                              │   QueryBus    │
     └───────┬───────┘                              └───────┬───────┘
             ▼                                              ▼
   CreateProductHandler                             GetProductsHandler
             │                                              │
             ▼ write                                        ▼ read
         ┌─────────┐                                   ┌─────────┐
         │ writeDB │                                   │ readDB  │
         └────┬────┘                                   └────▲────┘
              │                                             │
   kafkaClient.emit('product_created', product)             │
              │                                             │
              ▼                                             │
        ┌───────────┐        ┌──────────────────────┐       │
        │   Kafka   │───────▶│   ProductConsumer    │───────┘
        │  :9092    │        │ @EventPattern(...)   │
        └───────────┘        └──────────────────────┘
```

## Projects

| Project | Type | Description |
| --- | --- | --- |
| `product-service` | NestJS app | CQRS product API + Kafka consumer. HTTP on port `3000` (override with `PORT`). |
| `product-service-e2e` | E2E tests | End-to-end tests for the product service. |

## CQRS implementation

All CQRS code lives in `product-service/src/app`:

```
product-service/src
├── main.ts                         # HTTP app + Kafka microservice bootstrap
├── app/
│   ├── app.module.ts               # CqrsModule + Kafka ClientsModule wiring
│   ├── product.controller.ts       # Dispatches commands and queries
│   ├── product.consumer.ts         # Kafka consumer -> readDB
│   ├── product.store.ts            # In-memory writeDB and readDB
│   ├── commands/
│   │   ├── create-product.command.ts
│   │   └── create-product.handler.ts
│   └── queries/
│       ├── get-products.queries.ts
│       └── get-products.handler.ts
├── guards/rate-limit.guard.ts      # Present but not currently wired
└── redis/redis.service.ts          # Present but not currently wired
```

### 1. Module wiring

`app/app.module.ts` imports `CqrsModule` (which provides `CommandBus`, `QueryBus`, `EventBus`) and registers the Kafka client:

```ts
imports: [
  CqrsModule,
  ClientsModule.register([
    {
      name: 'KAFKA_SERVICE',
      transport: Transport.KAFKA,
      options: {
        client: { clientId: 'cqrs-client', brokers: ['localhost:9092'] },
        consumer: { groupId: 'cqrs-group' },
      },
    },
  ]),
],
controllers: [ProductController, ProductConsumer],
providers: [CreateProductHandler, GetProductsHandler],
```

> Handlers **must** be listed in `providers`. `CqrsModule` scans providers at bootstrap and registers each class carrying `@CommandHandler` / `@QueryHandler` metadata. If a handler is missing here, the bus throws `QueryHandlerNotFoundException` / `CommandHandlerNotFoundException`.

### 2. Write side (commands)

**Command** — `commands/create-product.command.ts` carries the data:

```ts
export class CtreateProductCommand {
  constructor(public readonly name: string) {}
}
```

**Handler** — `commands/create-product.handler.ts` performs the write:

```ts
@CommandHandler(CtreateProductCommand)
export class CreateProductHandler
  implements ICommandHandler<CtreateProductCommand> {
  async execute(command: CtreateProductCommand) {
    const product = { id: Date.now(), name: command.name };
    writeDB.push(product);
    return product;
  }
}
```

**Dispatch** — `product.controller.ts`:

```ts
@Post()
async create(@Body() body: any) {
  const product = await this.commandBus.execute(
    new CtreateProductCommand(body.name),
  );
  this.kafkaClient.emit('product_created', product);
  return { message: 'Command Executed!', product };
}
```

### 3. Read side (queries)

**Query** — `queries/get-products.queries.ts`:

```ts
export class GetProductsQuery {
  constructor(public readonly filter?: Record<string, unknown>) {}
}
```

**Handler** — `queries/get-products.handler.ts` returns the read model:

```ts
@QueryHandler(GetProductsQuery)
export class GetProductsHandler implements IQueryHandler<GetProductsQuery> {
  async execute(query: GetProductsQuery): Promise<any> {
    return readDB;
  }
}
```

**Dispatch** — `product.controller.ts`:

```ts
@Get()
async getProducts() {
  return this.queryBus.execute(new GetProductsQuery());
}
```

### 4. Keeping the read model in sync (Kafka)

The read model is projected asynchronously:

1. The command handler writes to `writeDB`.
2. The controller emits `product_created` through the Kafka client.
3. `ProductConsumer` (`@EventPattern('product_created')`) receives the event and appends it to `readDB`.
4. `GetProductsHandler` reads from `readDB`.

```ts
@Controller()
export class ProductConsumer {
  @EventPattern('product_created')
  handleProductCreated(@Payload() data: any) {
    readDB.push(data);
    console.log('Read Model Updated');
  }
}
```

This is **eventual consistency**: the read model updates shortly after the write, not in the same transaction. A `GET` issued immediately after a `POST` can briefly return `[]`.

### Under the hood: how a command/query finds its handler

The bus does **not** match handlers by class name. At decoration time:

- `@CommandHandler(CtreateProductCommand)` passes the command **constructor object** by reference and attaches `{ id: randomUUID() }` as `__command__` metadata on that class.
- The handler class records a back-reference to the command class as `__commandHandler__` metadata.
- At bootstrap `CommandBus` reads that back-reference, resolves the command's UUID, and stores `Map<uuid, () => handler.execute(command)>`.
- At runtime `execute(new CtreateProductCommand(...))` reads the instance's constructor, looks up the same UUID, and calls the bound handler.

Because the key is the class object plus its UUID — not the name — two classes sharing a name never collide, but using a *different* class object with the same name produces "no handler found".

## Endpoints

The service does not set a global route prefix, so routes are mounted at the root:

| Method | Path | Type | Description |
| --- | --- | --- | --- |
| `POST` | `/product` | Command | Creates a product in `writeDB` and emits `product_created`. |
| `GET` | `/product` | Query | Returns the `readDB` contents. |

```sh
curl -X POST http://localhost:3000/product \
  -H 'Content-Type: application/json' \
  -d '{"name":"New Task"}'

curl http://localhost:3000/product
```

You can also run these from `api-testing.http` with the VS Code REST Client extension.

## Tech stack

- [Nx](https://nx.dev) monorepo tooling
- [NestJS](https://nestjs.com) 12
- [`@nestjs/cqrs`](https://docs.nestjs.com/recipes/cqrs) for commands, queries, and buses
- [`@nestjs/microservices`](https://docs.nestjs.com/microservices/basics) + [KafkaJS](https://kafka.js.org) for the event channel
- [Kafka](https://kafka.apache.org) 3.9 (KRaft mode, single broker) and [Redis](https://redis.io) 7 via Docker Compose
- Jest for unit/e2e tests

## Prerequisites

- Node.js 20+ (see `package.json` / `@types/node`)
- npm (workspace uses `npm@11`)
- Docker + Docker Compose (for Kafka and Redis)

## Getting started

### 1. Install dependencies

```sh
npm install
```

### 2. Start Kafka (and Redis)

```sh
docker compose up -d
```

This starts:

- **Kafka** on `localhost:9092` (KRaft mode, no ZooKeeper).
- **Redis** on `localhost:6379` (used by the optional cache/rate-limit code).

Check they are up:

```sh
docker compose ps
```

### 3. Run the product service

```sh
npx nx serve product-service
```

The app boots the HTTP server on `http://localhost:3000` and connects a Kafka microservice consumer to `localhost:9092`.

### 4. Exercise the CQRS flow

```sh
# Command: write to writeDB and publish product_created
curl -X POST http://localhost:3000/product \
  -H 'Content-Type: application/json' \
  -d '{"name":"New Task"}'

# Query: read the projected readDB
curl http://localhost:3000/product
```

The `POST` response returns the created product. The `GET` returns the read model. If it is empty right after the `POST`, Kafka has not delivered the event yet — wait a moment and repeat the `GET` (eventual consistency).

### 5. Verify types and build (optional)

```sh
npx nx typecheck product-service
npx nx build product-service
```

## Common commands

```sh
npx nx serve product-service     # run the service
npx nx build product-service     # production build
npx nx typecheck product-service # TypeScript type check
npx nx test product-service      # unit tests
npx nx graph                     # visualize the project graph
```

## Configuration

Settings are currently hardcoded:

- **HTTP port:** `process.env.PORT` or `3000`.
- **Kafka broker:** `localhost:9092`.
- **Kafka client ids:** `cqrs-client` (producer) and `cqrs-consumer` (microservice consumer).
- **Kafka consumer group:** `cqrs-group`.
- **Kafka topic:** `product_created`.
- **Redis:** `localhost:6379` (cache/rate-limit code is present but not wired into `AppModule`).
- **Route prefix:** none (routes are `/product`, not `/api/product`).

## Notes and limitations

- `writeDB` and `readDB` are plain in-memory arrays (`product.store.ts`); all data is lost on restart.
- The read model is eventually consistent, so reads can lag writes.
- The Kafka client and the microservice consumer currently share `groupId: 'cqrs-group'`. If you add request/response (`send`) messaging, give the client its own group to avoid consumer-group rebalancing.
- The command class is misspelled `CtreateProductCommand`; rename it in both the command file and handler if you want to tidy this up.
- Commands and queries do not validate input yet; add DTOs + `class-validator` for production use.
- `AppController`, `AppService`, `RedisService`, and `RateLimitGuard` still exist (cache-aside, write-through, fixed-window rate limiting) but are currently **not registered** in `AppModule`.

## Stopping services

```sh
docker compose down
```
