import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import axios, { AxiosInstance } from 'axios';
import * as http from 'http';
import CircuitBreaker = require('opossum');

export interface CheckoutInput {
  amount: number;
  currency?: string;
  idempotencyKey: string;
}

export interface CheckoutResult {
  status: 'approved' | 'fallback_active';
  idempotencyKey: string;
  amount: number;
  data?: unknown;
  message?: string;
}

@Injectable()
export class PaymentService implements OnModuleDestroy {
  private readonly logger = new Logger(PaymentService.name);
  private readonly httpClient: AxiosInstance;
  private readonly breaker: CircuitBreaker<[CheckoutInput], CheckoutResult>;
  private readonly paymentServiceUrl =
    process.env.PAYMENT_SERVICE_URL ??
    'http://localhost:3001/api/payment/process';

  constructor() {
    const httpAgent = new http.Agent({
      keepAlive: true,
      maxSockets: Number(process.env.PAYMENT_MAX_SOCKETS ?? 128),
    });

    this.httpClient = axios.create({
      baseURL: this.paymentServiceUrl,
      timeout: 1200, // Per-attempt timeout (strictly less than breaker timeout)
      httpAgent,
    });

    const paymentAction = async (
      input: CheckoutInput,
    ): Promise<CheckoutResult> => {
      const responseData = await this.executeWithRetry(
        () =>
          this.httpClient.post(
            '',
            {
              amount: input.amount,
              currency: input.currency ?? 'INR',
              idempotencyKey: input.idempotencyKey,
            },
            {
              headers: {
                'Idempotency-Key': input.idempotencyKey,
              },
            },
          ),
        2, // Bounded retries for transient failures
        300, // Base delay in ms
      );

      return {
        status: 'approved',
        idempotencyKey: input.idempotencyKey,
        amount: input.amount,
        data: responseData,
      };
    };

    const options: CircuitBreaker.Options = {
      timeout: 5000, // Covers initial attempt + capped retries
      errorThresholdPercentage: 50,
      resetTimeout: 10000,
      rollingCountTimeout: 10000, // 10s rolling metrics window
      rollingCountBuckets: 10,
      volumeThreshold: 20, // Require at least 20 requests in window before tripping
    };

    this.breaker = new CircuitBreaker(paymentAction, options);

    this.breaker.fallback((input: CheckoutInput): CheckoutResult => {
      this.logger.warn(
        `Circuit open or call failed; fallback used for key=${input.idempotencyKey}`,
      );
      return {
        status: 'fallback_active',
        idempotencyKey: input.idempotencyKey,
        amount: input.amount,
        message: 'Payment system is temporarily busy',
      };
    });

    this.breaker.on('open', () =>
      this.logger.error('Circuit Breaker State: OPEN (blocking calls)'),
    );
    this.breaker.on('close', () =>
      this.logger.log('Circuit Breaker State: CLOSED (normal)'),
    );
    this.breaker.on('halfOpen', () =>
      this.logger.warn('Circuit Breaker State: HALF_OPEN (probing)'),
    );
  }

  private async executeWithRetry<T>(
    fn: () => Promise<{ data: T }>,
    retriesLeft: number,
    baseDelayMs: number,
  ): Promise<T> {
    try {
      const response = await fn();
      return response.data;
    } catch (error) {
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;

      // Do not retry 4xx client errors (except 429 Too Many Requests)
      if (status && status >= 400 && status < 500 && status !== 429) {
        throw error;
      }

      if (retriesLeft <= 0) {
        throw error;
      }

      const exponentialDelay = Math.min(baseDelayMs * 2, 1200);
      const jitterMs = Math.random() * 150;
      const waitMs = Math.round(exponentialDelay + jitterMs);

      this.logger.warn(
        `Payment attempt failed (${status ?? 'network/timeout'}). Retrying in ${waitMs}ms (${retriesLeft} left)`,
      );

      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return this.executeWithRetry(fn, retriesLeft - 1, exponentialDelay);
    }
  }

  async checkout(input: CheckoutInput): Promise<CheckoutResult> {
    return this.breaker.fire(input);
  }

  onModuleDestroy() {
    this.breaker.shutdown();
  }
}
