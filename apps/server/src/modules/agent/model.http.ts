import type { ModelHttp, ModelHttpRequest, ModelHttpResponse } from './model.types';

/** 生产 HTTP 适配器；只返回状态码与文本，JSON 解析与错误映射在 ModelService。 */
export class FetchModelHttp implements ModelHttp {
  async request(input: ModelHttpRequest): Promise<ModelHttpResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs);
    try {
      const response = await fetch(input.url, {
        method: 'POST',
        headers: input.headers,
        body: input.body,
        signal: controller.signal,
      });
      return { status: response.status, text: await response.text() };
    } finally {
      clearTimeout(timer);
    }
  }
}
