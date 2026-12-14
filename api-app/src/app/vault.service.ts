import { Injectable, OnModuleInit } from '@nestjs/common';
import Vault from 'node-vault';

@Injectable()
export class VaultService implements OnModuleInit {
  private readonly vault: any;
  private dbSecret: string = '';

  constructor() {
    this.vault = Vault({
      apiVersion: 'v1',
      endpoint: 'http://localhost:8200',
      token: 'my-super-secret-token',
    });
  }
  async onModuleInit() {
    try {
      const response: any = await this.vault.read(
        'secret/data/secret/data/config',
      );
      if (response?.data?.data) {
        this.dbSecret = response.data.data.DATABASE_URL;
        console.log('Secret fetched successfully!!!');
      } else {
        console.warn('Failed to fetch the secret');
      }
    } catch (error: any) {
      console.error({ error }, 'Something went wrong');
    }
  }

  getDatabaseUrl(): string {
    return this.dbSecret;
  }
}
