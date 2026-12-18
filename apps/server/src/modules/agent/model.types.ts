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

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };

export interface ModelToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ModelToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ModelChatMessage {
  role: ChatRole;
  content: string | ChatContentPart[] | null;
  tool_calls?: ModelToolCall[];
  tool_call_id?: string;
  name?: string;
  /** 部分 OpenAI 兼容推理模型在多轮 tool_calls 中要求保留 assistant 推理片段。 */
  reasoning_content?: string | null;
}

export interface ModelChatOptions {
  temperature?: number;
  maxTokens?: number;
  tools?: ModelToolDefinition[];
  toolChoice?: 'auto' | 'none' | 'required';
}

export interface ModelUsage {
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  model: string;
  failoverUsed?: boolean;
}

export interface ModelChatResult {
  content: string;
  usage: ModelUsage;
  toolCalls?: ModelToolCall[];
  reasoningContent?: string | null;
  finishReason?: string;
}

export interface ModelPreset {
  id: string;
  name: string;
  baseUrl: string;
  chatModel: string;
  backupChatModel?: string;
  embeddingModel?: string;
  embeddingDim?: number;
}

/** 内置主流模型预设（OpenAI 兼容协议），仅作为配置模板，不绑定任何厂商密钥。 */
export const MODEL_PRESETS: readonly ModelPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    chatModel: 'deepseek-chat',
    backupChatModel: 'deepseek-reasoner',
  },
  {
    id: 'qwen',
    name: '通义千问（兼容模式）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    chatModel: 'qwen-plus',
    backupChatModel: 'qwen-turbo',
    embeddingModel: 'text-embedding-v3',
    embeddingDim: 1_024,
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    chatModel: 'gpt-4o-mini',
    backupChatModel: 'gpt-4.1-mini',
    embeddingModel: 'text-embedding-3-small',
    embeddingDim: 1_536,
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    chatModel: 'glm-4-flash',
    backupChatModel: 'glm-4-plus',
  },
  {
    id: 'custom',
    name: '自定义 OpenAI 兼容网关',
    baseUrl: '',
    chatModel: '',
  },
];

export interface BackupModelConfig {
  baseUrl: string;
  chatModel: string;
  timeoutMs: number;
  apiKey?: string;
}

export interface ModelConfig {
  baseUrl: string;
  chatModel: string;
  embeddingModel?: string;
  embeddingDim?: number;
  activeEmbeddingDim?: number;
  timeoutMs: number;
  apiKey?: string;
  preset?: string;
  maxRetries?: number;
  backup?: BackupModelConfig;
}

export interface ModelBackupSettings {
  baseUrl: string;
  chatModel: string;
  timeoutMs: number;
  hasApiKey: boolean;
  apiKeyMasked?: string;
}

export interface ModelSettings extends Omit<ModelConfig, 'backup'> {
  hasApiKey: boolean;
  apiKeyMasked?: string;
  updatedAt?: string;
  backup?: ModelBackupSettings;
  presets?: readonly ModelPreset[];
}