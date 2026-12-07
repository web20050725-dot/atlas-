export type {
  ApiErrorPayload,
  ApiErrorResponse,
  ApiSuccess,
  PageQuery,
  PageResult,
  ResponseMeta,
} from '@atlas/shared-types';

/** 前端统一使用的成功响应别名。 */
export type ApiResponse<T> = import('@atlas/shared-types').ApiSuccess<T>;
