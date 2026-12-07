import { Global, Module } from '@nestjs/common';
import { db, type Database } from './db';

export const DATABASE = Symbol('DATABASE');

@Global()
@Module({
  providers: [{ provide: DATABASE, useValue: db }],
  exports: [DATABASE],
})
export class DatabaseModule {}

export type DatabaseProvider = Database;
