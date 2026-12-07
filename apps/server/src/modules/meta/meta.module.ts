import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module';
import { MetaController } from './meta.controller';
import { MetaRepository } from './meta.repository';
import { MetaService } from './meta.service';

@Module({
  imports: [IamModule],
  controllers: [MetaController],
  providers: [MetaRepository, MetaService],
  exports: [MetaRepository, MetaService],
})
export class MetaModule {}
