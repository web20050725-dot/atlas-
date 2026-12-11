import axios, { AxiosError, type AxiosRequestConfig } from 'axios';
import {
  ERROR_CODES,
  type ApiErrorResponse,
  type ApiSuccess,
  type ErrorCode,
} from '@atlas/shared-types';
import { env } from '@/config/env';

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status?: number;
  readonly details?: unknown;
  readonly traceId?: string;

  constructor(
    code: ErrorCode,
    message: string,
    status?: number,
    details?: unknown,
    traceId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
    this.traceId = traceId;
  }
}

let unauthorizedHandler: (() => void) | null = null;
let unauthorizedHandled = false;

/** 由 Router 内的 RootLayout 注入，避免 http → store → api 的循环依赖。 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
  unauthorizedHandled = false;
}

/** 401 统一收口；并发 401 只通知一次，避免重复清会话与跳转。 */
export function notifyUnauthorized(status: number | undefined, url?: string): void {
  if (status !== 401 || url?.includes('/auth/login') || unauthorizedHandled) return;
  unauthorizedHandled = true;
  unauthorizedHandler?.();
  window.setTimeout(() => {
    unauthorizedHandled = false;
  }, 1_000);
}

function readCookie(name: string): string | undefined {
  const prefix = `${name}=`;
  const cookie = document.cookie
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(prefix));
  return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : undefined;
}

function isApiSuccess<T>(value: ApiSuccess<T> | T): value is ApiSuccess<T> {
  return typeof value === 'object' && value !== null && 'data' in value && 'meta' in value;
}

const client = axios.create({
  baseURL: env.apiBaseUrl,
  withCredentials: true,
  timeout: 30_000,
});

client.interceptors.request.use((config) => {
  const method = (config.method ?? 'get').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrfToken = readCookie('atlas_csrf');
    if (csrfToken) {
      config.headers.set('X-CSRF-Token', csrfToken);
    }
  }
  return config;
});

client.interceptors.response.use(
  (response) => response,
  (error: unknown) => {
    const axiosError = error as AxiosError<ApiErrorResponse>;
    const status = axiosError.response?.status;
    const payload = axiosError.response?.data?.error;
    const apiError = new ApiError(
      payload?.code ?? ERROR_CODES.INTERNAL_ERROR,
      payload?.message ?? axiosError.message ?? '网络请求失败',
      status,
      payload?.details,
      payload?.traceId,
    );

    notifyUnauthorized(status, axiosError.config?.url);

    return Promise.reject(apiError);
  },
);

/** 所有业务请求的唯一底层入口；成功时解包 `{ data, meta }`。 */
export async function request<T>(config: AxiosRequestConfig): Promise<T> {
  const response = await client.request<ApiSuccess<T> | T>(config);
  const body = response.data;
  return isApiSuccess<T>(body) ? body.data : (body as T);
}

/** 兼容列表接口的两种返回：裸数组或 `{ items: [...] }`。 */
export function asList<T>(value: T[] | { items?: T[] } | null | undefined): T[] {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.items)) return value.items;
  return [];
}

export const http = {
  get<T>(url: string, config?: Omit<AxiosRequestConfig, 'url' | 'method'>): Promise<T> {
    return request<T>({ ...config, method: 'GET', url });
  },
  post<T>(
    url: string,
    data?: unknown,
    config?: Omit<AxiosRequestConfig, 'url' | 'method' | 'data'>,
  ): Promise<T> {
    return request<T>({ ...config, method: 'POST', url, data });
  },
  put<T>(
    url: string,
    data?: unknown,
    config?: Omit<AxiosRequestConfig, 'url' | 'method' | 'data'>,
  ): Promise<T> {
    return request<T>({ ...config, method: 'PUT', url, data });
  },
  patch<T>(
    url: string,
    data?: unknown,
    config?: Omit<AxiosRequestConfig, 'url' | 'method' | 'data'>,
  ): Promise<T> {
    return request<T>({ ...config, method: 'PATCH', url, data });
  },
  delete<T>(url: string, config?: Omit<AxiosRequestConfig, 'url' | 'method'>): Promise<T> {
    return request<T>({ ...config, method: 'DELETE', url });
  },
};

/** 鉴权下载：由浏览器携带 HttpOnly Cookie，不在前端读取 token。 */
export async function downloadFile(
  url: string,
  fallbackFileName: string,
  config?: Omit<AxiosRequestConfig, 'url' | 'method' | 'responseType'>,
): Promise<void> {
  const response = await client.get<Blob>(url, { ...config, responseType: 'blob' });
  const disposition = response.headers['content-disposition'] as string | undefined;
  const matched = /filename\*?=(?:UTF-8'')?["']?([^;"']+)/i.exec(disposition ?? '');
  const fileName = matched?.[1] ? decodeURIComponent(matched[1]) : fallbackFileName;
  const blobUrl = URL.createObjectURL(response.data);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(blobUrl);
}

/** 需鉴权的图片/证件照预览；调用方卸载时必须 revokeObjectURL。 */
export async function fetchAuthBlobUrl(url: string): Promise<string> {
  const response = await client.get<Blob>(url, { responseType: 'blob' });
  return URL.createObjectURL(response.data);
}
