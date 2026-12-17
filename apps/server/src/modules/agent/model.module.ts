import { Module } from '@nestjs/common';
import { AgentRunService } from './agent-run.service';
import { AgentRuntimeRepository } from './agent-runtime.repository';
import { FetchModelHttp } from './model.http';
import { ModelRepository } from './model.repository';
import { ModelService } from './model.service';
import { MODEL_HTTP } from './model.types';

@Module({
  providers: [
    AgentRuntimeRepository,
    AgentRunService,
    ModelRepository,
    ModelService,
    {
      provide: MODEL_HTTP,
      useFactory: () => new FetchModelHttp(),
    },
  ],
  exports: [ModelService, ModelRepository, AgentRunService, AgentRuntimeRepository],
})
export class ModelModule {}