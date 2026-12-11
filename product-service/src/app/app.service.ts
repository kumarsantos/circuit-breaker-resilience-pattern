import { Injectable, Inject } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';

const products = [
  {
    id: 1,
    name: 'Iphone',
    price: 40000,
  },
];

@Injectable()
export class AppService {
  constructor(@Inject(CACHE_MANAGER) private cacheManager: Cache) {}

  // Cache Aside Method - > Hit cache if miss then fetch from db then update cache and return data
  async getProduct(id: number) {
    const cacheKey = `product:${id}`;
    const cacheProduct = await this.cacheManager.get(cacheKey);
    if (cacheProduct) {
      console.log('Cache Hit');
      return cacheProduct;
    }
    console.log('Cache Miss');
    const product = products.find((item) => item.id === id);
    await this.cacheManager.set(cacheKey, product);

    return product;
  }

  // Cache Write Through Method -> Update DB and Cache At the same time
  async updateProduct(id: number, price: number) {
    const product = products.find((item) => item.id === id);

    if (!product) {
      return { message: 'Product not found' };
    }

    product.price = price;

    const cacheKey = `product:${id}`;
    await this.cacheManager.set(cacheKey, product);

    return { message: 'Product updated successfully', product };
  }
}
