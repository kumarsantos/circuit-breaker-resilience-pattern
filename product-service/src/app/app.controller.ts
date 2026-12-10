import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { AppService } from './app.service';
import { RateLimitGuard } from '../guards/rate-limit.guard';
@Controller('product')
@UseGuards(RateLimitGuard)
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get(':id')
  async getProduct(@Param('id') pid: string) {
    return await this.appService.getProduct(+pid);
  }

  @Get(':id/:price')
  async updateProduct(@Param('id') pid: string, @Param('price') price: string) {
    return await this.appService.updateProduct(+pid, +price);
  }
}
