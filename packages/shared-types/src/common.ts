import type { ErrorCode } from './errors';

/** 服务端统一响应元信息。 */
export interface ResponseMeta {
  traceId: string;
  timestamp: string;
  configVersion?: string;
}

/** 成功响应信封，与 docs/05-接口规范.md §1.2 保持一致。 */
export interface ApiSuccess<T> {
  data: T;
  meta: ResponseMeta;
}

/** 失败响应中的错误体。 */
export interface ApiErrorPayload {
  code: ErrorCode;
  message: string;
  details?: unknown;
  traceId?: string;
}

/** 失败响应信封。 */
export interface ApiErrorResponse {
  error: ApiErrorPayload;
}

export interface PageQuery {
  page: number;
  pageSize: number;
  keyword?: string;
}

export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
