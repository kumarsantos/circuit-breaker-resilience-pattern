import { Controller, Get } from '@nestjs/common';

@Controller('users')
export class AppController {
  @Get()
  getUsers() {
    return {
      succes: true,
      message: 'Users fetched successfully',
      servedByPort: process.env.PORT || 3000,
    };
  }
}
