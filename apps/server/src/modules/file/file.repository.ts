import { and, eq } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { files } from '../../common/db/schema/report';

export interface CreateFileRecord {
  tenantId: string;
  bucket: string;
  objectKey: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedBy: string;
}

export interface FileRecord {
  id: string;
  tenantId: string;
  bucket: string;
  objectKey: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedBy: string;
  createdAt: Date;
}

@Injectable()
export class FileRepository {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async create(input: CreateFileRecord): Promise<FileRecord> {
    const rows = await this.db.insert(files).values(input).returning();
    const row = rows[0];
    if (!row) throw new Error('文件记录写入失败');
    return row;
  }

  async findById(tenantId: string, id: string): Promise<FileRecord | null> {
    const rows = await this.db
      .select()
      .from(files)
      .where(and(eq(files.tenantId, tenantId), eq(files.id, id)))
      .limit(1);
    return rows[0] ?? null;
  }
}
