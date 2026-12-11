import { Controller } from '@nestjs/common';
import { EventPattern, Payload } from '@nestjs/microservices';
import { readDB } from './product.store';

@Controller()
export class ProductConsumer {
  @EventPattern('product_created')
  handleProductCreated(@Payload() data: any) {
    readDB.push(data);
    console.log('Read Modal Updated');
  }
}
