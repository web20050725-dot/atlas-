import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FileController } from './file.controller';
import { FileRepository } from './file.repository';
import { FileService } from './file.service';
import { FILE_STORAGE, createFileStorage } from './file.storage';

@Module({
  imports: [AuditModule],
  controllers: [FileController],
  providers: [
    FileRepository,
    FileService,
    {
      provide: FILE_STORAGE,
      useFactory: createFileStorage,
    },
  ],
  exports: [FileService, FileRepository, FILE_STORAGE],
})
export class FileModule {}
