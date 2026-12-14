import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import CircuitBreaker = require('opossum');

@Injectable()
export class AppService {
  private readonly logger = new Logger(AppService.name);
  private readonly breaker: CircuitBreaker;
  // URL of the downstream payment endpoint this breaker protects
  private readonly paymentServiceUrl =
    'http://localhost:3001/api/payment/process';

  constructor() {
    // The action executed whenever the breaker is closed and a call goes through
    const paymentAction = async (amount: number) => {
      return this.executeWithRetry(
        () => axios.post(this.paymentServiceUrl, { amount }),
        3,
        1000,
      );
    };
    // Configuration object for the circuit breaker
    const options: CircuitBreaker.Options = {
      // Treat any call taking longer than 3000ms as a failure
      timeout: 3000,
      // Open the circuit once 50% of calls fail
      errorThresholdPercentage: 50,
      // Wait 10000ms before probing the service again (HALF_OPEN)
      resetTimeout: 10000,
    };
    this.breaker = new CircuitBreaker(paymentAction, options);

    // Response returned instead of calling the service when the circuit is open
    this.breaker.fallback((amount: number) => {
      this.logger.warn('Circuit is Open. Fallback Response!');
      return {
        status: 'fallback_active',
        message: 'Payment System is currently busy',
        amount,
      };
    });
    // Listen for the OPEN state: calls are now being blocked
    this.breaker.on('open', () =>
      this.logger.error('Circuit Breaker State: OPEN(Blocked)'),
    );
    // Listen for the CLOSED state: the downstream service is healthy
    this.breaker.on('close', () =>
      this.logger.log('Circuit Breaker State: CLOSED(Normal)'),
    );
    // Listen for the HALF_OPEN state: probing whether the service recovered
    this.breaker.on('halfOpen', () =>
      this.logger.warn('Circuit Breaker State: HALF_OPEN(Testing)'),
    );
  }

  // Recursively retries an operation with exponential backoff plus jitter
  private async executeWithRetry(
    fn: () => Promise<any>,
    // Number of retries still available
    retries: number,
    // Delay before the next retry, in milliseconds
    delay: number,
  ): Promise<any> {
    try {
      const response = await fn();
      return response.data;
    } catch (error) {
      // Ignore client errors (4xx): retrying them would not help
      if (
        axios.isAxiosError(error) &&
        error.response &&
        error.request.status >= 400 &&
        error.request.status < 500
      ) {
        // Re-throw immediately for 4xx responses
        throw error;
      }
      // Stop retrying once the retry budget is exhausted
      if (retries <= 0) {
        // Surface the last error to the caller
        throw error;
      }
      // Add random jitter so retries are not synchronized
      const jitter = Math.random() * 200;
      // Exponential backoff: double the delay and add the jitter
      const nextDelay = delay * 2 + jitter;

      this.logger.warn(
        `Request Failed!, Retry in ${Math.round(nextDelay)}ms... ${retries} retries left`,
      );

      // Pause for the computed delay before retrying
      await new Promise((res) => setTimeout(res, nextDelay));

      // Retry recursively with one fewer attempt and the increased delay
      return this.executeWithRetry(fn, retries - 1, nextDelay);
    }
  }

  // Public entry point called by the controller to process a payment
  async checkout(amount: number) {
    // Fire the breaker with the amount; the fallback runs if the circuit is open
    return this.breaker.fire(amount);
  }
}
