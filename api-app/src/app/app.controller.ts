import { Controller, Get } from '@nestjs/common';
import { VaultService } from './vault.service';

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
