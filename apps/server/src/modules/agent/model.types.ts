export const MODEL_HTTP = Symbol('MODEL_HTTP');

export interface ModelHttpRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface ModelHttpResponse {
  status: number;
  text: string;
}

/** 可注入 HTTP 适配器，测试可完全离线验证网关、熔断与降级。 */
export interface ModelHttp {
  request(input: ModelHttpRequest): Promise<ModelHttpResponse>;
}

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ModelChatMessage {
  role: ChatRole;
  content: string;
}

export interface ModelChatOptions {
  temperature?: number;
  maxTokens?: number;
}

export interface ModelUsage {
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  model: string;
}

export interface ModelChatResult {
  content: string;
  usage: ModelUsage;
}

export interface ModelConfig {
  baseUrl: string;
  chatModel: string;
  embeddingModel?: string;
  embeddingDim?: number;
  activeEmbeddingDim?: number;
  timeoutMs: number;
  apiKey?: string;
}

export interface ModelSettings extends ModelConfig {
  hasApiKey: boolean;
  apiKeyMasked?: string;
  updatedAt?: string;
}
