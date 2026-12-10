import { Injectable, OnModuleInit } from '@nestjs/common';

import { createClient } from 'redis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  public client = createClient({
    url: process.env.REDIS_URL || 'redis://localhost:6379',
  });

  async onModuleInit() {
    this.client.on('error', (err) => {
      console.error('Redis Error:', err);
    });

    await this.client.connect();

    console.log('Redis connected successfully');
  }

  async onModuleDestroy() {
    await this.client.destroy();
  }
}
