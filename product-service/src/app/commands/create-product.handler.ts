import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';

import { CtreateProductCommand } from './create-product.command';

import { writeDB } from '../product.store';

@CommandHandler(CtreateProductCommand)
export class CreateProductHandler implements ICommandHandler<CtreateProductCommand> {
  async execute(command: CtreateProductCommand) {
    const product = {
      id: Date.now(),
      name: command.name,
    };
    writeDB.push(product);
    return product;
  }
}
