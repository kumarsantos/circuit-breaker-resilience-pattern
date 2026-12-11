import { Module } from '@nestjs/common';
// import { CacheModule } from '@nestjs/cache-manager';
// import { redisStore } from 'cache-manager-redis-store';

// import { RedisService } from '../redis/redis.service';
// import { RateLimitGuard } from '../guards/rate-limit.guard';
import { CqrsModule } from '@nestjs/cqrs';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { ProductController } from './product.controller';
import { ProductConsumer } from './product.consumer';
import { CreateProductHandler } from './commands/create-product.handler';
import { GetProductsHandler } from './queries/get-products.handler';

@Module({
  imports: [
    // CacheModule.registerAsync({
    //   isGlobal: true,
    //   useFactory: async () => ({
    //     store: await redisStore({
    //       socket: {
    //         host: 'localhost',
    //         port: 6379,
    //       },
    //       ttl: 60,
    //     }),
    //   }),
    // }),
    CqrsModule,
    ClientsModule.register([
      {
        name: 'KAFKA_SERVICE',
        transport: Transport.KAFKA,
        options: {
          client: {
            clientId: 'cqrs-client',
            brokers: ['localhost:9092'],
          },
          consumer: {
            groupId: 'cqrs-group',
          },
        },
      },
    ]),
  ],
  controllers: [ProductController, ProductConsumer],
  providers: [
    // RedisService,
    // RateLimitGuard,
    CreateProductHandler,
    GetProductsHandler,
  ],
})
export class AppModule {}
