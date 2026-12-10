import {
  CanActivate,
  ExecutionContext,
  Injectable,
  HttpStatus,
  HttpException,
} from '@nestjs/common';
import { RedisService } from '../redis/redis.service';
// Fix window rate limiting algorithm
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly redisService: RedisService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const ip = request.ip || 'unknown';
    const key = `rate_limit:${ip}`;
    const currentRequest = await this.redisService.client.incr(key);
    if (currentRequest === 1) {
      await this.redisService.client.expire(key, 60);
    }
    if (currentRequest > 5) {
      throw new HttpException(
        'Too many requests. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
