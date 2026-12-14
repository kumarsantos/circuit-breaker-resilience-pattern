import { Injectable, HttpException, HttpStatus } from '@nestjs/common';

@Injectable()
export class AppService {
  private isServiceHealth = true;
  processPayment(amount: number) {
    if (!this.isServiceHealth) {
      throw new HttpException(
        'Payment gateway is down',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    return {
      status: 'success',
      transactionId: `TXN-${Math.floor(Math.random() * 100000)}`,
      amount,
    };
  }
  toggleHealth(status: boolean) {
    this.isServiceHealth = status;
    return { status: `Payment service health is set to ${status}` };
  }
}
