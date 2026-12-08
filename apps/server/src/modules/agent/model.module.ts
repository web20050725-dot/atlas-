import { Module } from '@nestjs/common';
import { FetchModelHttp } from './model.http';
import { ModelRepository } from './model.repository';
import { ModelService } from './model.service';
import { MODEL_HTTP } from './model.types';

@Module({
  providers: [
    ModelRepository,
    ModelService,
    {
      provide: MODEL_HTTP,
      useFactory: () => new FetchModelHttp(),
    },
  ],
  exports: [ModelService, ModelRepository],
})
export class ModelModule {}
