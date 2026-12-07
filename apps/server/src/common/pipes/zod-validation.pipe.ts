import { Injectable, type PipeTransform } from '@nestjs/common';
import type { ZodSchema } from 'zod';
import { AppException, ERROR_CODES } from '@atlas/shared-types';

/**
 * 将 zod 校验失败收敛为统一 VALIDATION_FAILED 业务异常。
 * 控制器可按参数传入 schema；未传时仅透传原值，便于全局注册。
 */
@Injectable()
export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema?: ZodSchema<unknown>) {}

  transform(value: unknown): unknown {
    if (!this.schema) {
      return value;
    }

    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '请求参数校验失败',
        400,
        result.error.flatten(),
      );
    }

    return result.data;
  }
}
