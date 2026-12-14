import { Body, Controller, Post } from '@nestjs/common';
import { AppService } from './app.service';

@Controller('order')
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Post('process')
  checkout(@Body() body: { amount: number }) {
    return this.appService.checkout(body.amount);
  }
}
