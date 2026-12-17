import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const KB_OCR_RUNNER = Symbol('KB_OCR_RUNNER');
export const KB_SETTINGS_CATEGORY = 'kb';
export const KB_SETTINGS_KEY = 'retrieval';

export type OcrPolicy = 'auto' | 'caption_only' | 'full';

export type OcrSkipReason =
  | 'tool_missing'
  | 'timeout'
  | 'error'
  | 'empty'
  | 'unsupported_src'
  | 'policy_caption_only';

export interface KbRetrievalSettings {
  ocrPolicy: OcrPolicy;
  screenshotScoreFactor: number;
  queryRewriteEnabled: boolean;
  rerankEnabled: boolean;
  visionEnabled: boolean;
  ocrTimeoutMs: number;
}

export const DEFAULT_KB_RETRIEVAL_SETTINGS: KbRetrievalSettings = {
  ocrPolicy: 'auto',
  screenshotScoreFactor: 0.5,
  queryRewriteEnabled: false,
  rerankEnabled: false,
  visionEnabled: false,
  ocrTimeoutMs: 8_000,
};

export function sanitizeKbRetrievalSettings(
  value: Record<string, unknown> | null | undefined,
): KbRetrievalSettings {
  const raw = value ?? {};
  const policy =
    raw.ocrPolicy === 'caption_only' || raw.ocrPolicy === 'full' ? raw.ocrPolicy : 'auto';
  const factor =
    typeof raw.screenshotScoreFactor === 'number' && Number.isFinite(raw.screenshotScoreFactor)
      ? Math.min(1, Math.max(0.1, raw.screenshotScoreFactor))
      : DEFAULT_KB_RETRIEVAL_SETTINGS.screenshotScoreFactor;
  const timeout =
    typeof raw.ocrTimeoutMs === 'number' && Number.isFinite(raw.ocrTimeoutMs)
      ? Math.min(30_000, Math.max(500, Math.round(raw.ocrTimeoutMs)))
      : DEFAULT_KB_RETRIEVAL_SETTINGS.ocrTimeoutMs;
  return {
    ocrPolicy: policy,
    screenshotScoreFactor: Math.round(factor * 100) / 100,
    queryRewriteEnabled: raw.queryRewriteEnabled === true,
    rerankEnabled: raw.rerankEnabled === true,
    visionEnabled: raw.visionEnabled === true,
    ocrTimeoutMs: timeout,
  };
}

export interface MarkdownImage {
  index: number;
  alt: string;
  src: string;
}

const MARKDOWN_IMAGE_PATTERN = /!\[([^\]]*)\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g;

/** 提取 Markdown 内嵌图片（alt 作为 caption，src 支持文件 URL、data URI 等）。 */
export function extractMarkdownImages(text: string): MarkdownImage[] {
  const images: MarkdownImage[] = [];
  let match: RegExpExecArray | null;
  MARKDOWN_IMAGE_PATTERN.lastIndex = 0;
  while ((match = MARKDOWN_IMAGE_PATTERN.exec(text)) !== null) {
    const rawSrc = (match[2] ?? '').trim();
    const src = rawSrc.startsWith('<') && rawSrc.endsWith('>') ? rawSrc.slice(1, -1) : rawSrc;
    if (!src) continue;
    images.push({
      index: images.length,
      alt: (match[1] ?? '').trim(),
      src,
    });
    if (images.length >= 50) break;
  }
  return images;
}

/** 主正文切块前移除图片标记（保留 caption），避免 data URI/base64 污染正文向量。 */
export function stripMarkdownImages(text: string): string {
  return text
    .replace(MARKDOWN_IMAGE_PATTERN, (_raw, alt: string) => (alt ?? '').trim())
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const DATA_URI_PATTERN = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/;

export function parseImageDataUri(
  src: string,
): { buffer: Buffer; mimeType: string; extension: string } | null {
  const match = DATA_URI_PATTERN.exec(src.trim());
  if (!match?.[1] || !match[2]) return null;
  const mimeType = match[1].toLowerCase();
  const extension =
    {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/jpg': '.jpg',
      'image/webp': '.webp',
      'image/gif': '.gif',
    }[mimeType] ?? '.png';
  try {
    const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (buffer.length === 0) return null;
    return { buffer, mimeType, extension };
  } catch {
    return null;
  }
}

/** 系统截图（演示数据、后台截图等）需要按折减系数降低命中权重，避免演示数字压过制度正文。 */
export function isScreenshotImage(alt: string, src: string): boolean {
  return /截图|演示|screenshot|screen\s*shot|dashboard/i.test(`${alt} ${src}`);
}

export function detectScannedPdfPages(pageCount: number, text: string, maxPages = 20): number[] {
  const count = Math.min(Math.max(Math.trunc(pageCount), 0), 200);
  if (count === 0) return [];
  const averageChars = text.replace(/\s+/g, '').length / count;
  if (averageChars >= 30) return [];
  return Array.from({ length: Math.min(count, maxPages) }, (_, index) => index + 1);
}

export interface ImageChunkDraft {
  sectionTitle: string;
  content: string;
  kind: 'image';
  metadata: Record<string, unknown>;
  embedContent: boolean;
}

/**
 * OCR 防向量污染策略：
 * - auto：OCR 文本只写入 metadata.ocr_text 供全文命中与折减，不进入正文 content/向量；caption 可向量化；
 * - caption_only：不调用 OCR，仅索引 caption；
 * - full：OCR 文本并入 content 并可向量化。
 */
export function buildImageChunk(input: {
  title: string;
  alt: string;
  imageUrl?: string;
  isScreenshot: boolean;
  ocrText?: string;
  ocrStatus?: string;
  policy: OcrPolicy;
}): ImageChunkDraft {
  const alt = input.alt.trim();
  const ocrText = (input.ocrText ?? '').trim();
  const baseMetadata: Record<string, unknown> = {
    kind: 'image',
    alt,
    is_screenshot: input.isScreenshot,
    ...(input.imageUrl ? { image_url: input.imageUrl } : {}),
    ocr_policy: input.policy,
    ocr_status:
      input.ocrStatus ?? (input.policy === 'caption_only' ? 'policy_caption_only' : 'done'),
  };
  if (input.policy === 'full') {
    return {
      sectionTitle: alt || '图片',
      content: [alt, ocrText].filter(Boolean).join('\n') || `[图片] ${input.title}`,
      kind: 'image',
      metadata: { ...baseMetadata, ocr_text: ocrText },
      embedContent: true,
    };
  }
  return {
    sectionTitle: alt || '图片',
    content: alt || `[图片] ${input.title}`,
    kind: 'image',
    metadata: {
      ...baseMetadata,
      ocr_text: input.policy === 'auto' ? ocrText : '',
    },
    embedContent: Boolean(alt),
  };
}

export interface OcrImageResult {
  text: string;
  skipped?: OcrSkipReason;
}

export interface OcrPdfPageResult {
  page: number;
  text: string;
  skipped?: OcrSkipReason;
}

export interface KbOcrRunner {
  ocrImage(buffer: Buffer, options?: { timeoutMs?: number }): Promise<OcrImageResult>;
  ocrPdfPages(
    buffer: Buffer,
    pages: number[],
    options?: { timeoutMs?: number },
  ): Promise<OcrPdfPageResult[]>;
}

function timeoutMsOf(value: number | undefined, fallback = 8_000): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(30_000, Math.max(200, Math.round(value)));
}

function classifyExecError(error: unknown): OcrSkipReason {
  if (!error || typeof error !== 'object') return 'error';
  const err = error as { code?: string | number; killed?: boolean; signal?: string };
  if (err.code === 'ENOENT') return 'tool_missing';
  if (err.killed || err.signal === 'SIGTERM' || err.code === 'ETIMEDOUT') return 'timeout';
  return 'error';
}

/**
 * 可选系统依赖实现：优先调用 `tesseract` 与 `pdftoppm`。
 * 未安装、单图超时或执行失败都返回 skipped，由上层降级跳过且不把文档标失败。
 */
export class DefaultKbOcrRunner implements KbOcrRunner {
  private readonly available = new Map<string, Promise<boolean>>();

  private commandAvailable(command: string): Promise<boolean> {
    const cached = this.available.get(command);
    if (cached) return cached;
    const task = execFileAsync(command, ['--version'], { timeout: 2_000 })
      .then(() => true)
      .catch((error: unknown) => {
        const code = error && typeof error === 'object' ? (error as { code?: string }).code : undefined;
        // ENOENT 明确未安装；其他错误视为存在但版本探测异常，实际 OCR 调用仍会兜底。
        return code !== 'ENOENT';
      });
    this.available.set(command, task);
    return task;
  }

  async ocrImage(buffer: Buffer, options?: { timeoutMs?: number }): Promise<OcrImageResult> {
    if (!(await this.commandAvailable('tesseract'))) {
      return { text: '', skipped: 'tool_missing' };
    }
    const timeoutMs = timeoutMsOf(options?.timeoutMs);
    const dir = await mkdtemp(join(tmpdir(), 'atlas-ocr-'));
    try {
      const imagePath = join(dir, 'input.png');
      await writeFile(imagePath, buffer);
      const lang = process.env.TESSERACT_LANG?.trim() || 'chi_sim+eng';
      const { stdout } = await execFileAsync(
        'tesseract',
        [imagePath, 'stdout', '-l', lang],
        { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      );
      const text = Buffer.isBuffer(stdout) ? stdout.toString('utf8').trim() : String(stdout).trim();
      if (!text) return { text: '', skipped: 'empty' };
      return { text };
    } catch (error) {
      return { text: '', skipped: classifyExecError(error) };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async ocrPdfPages(
    buffer: Buffer,
    pages: number[],
    options?: { timeoutMs?: number },
  ): Promise<OcrPdfPageResult[]> {
    const uniquePages = [...new Set(pages.filter((page) => Number.isInteger(page) && page > 0))];
    if (uniquePages.length === 0) return [];
    const [hasPdftoppm, hasTesseract] = await Promise.all([
      this.commandAvailable('pdftoppm'),
      this.commandAvailable('tesseract'),
    ]);
    if (!hasPdftoppm || !hasTesseract) {
      return uniquePages.map((page) => ({ page, text: '', skipped: 'tool_missing' }));
    }
    const timeoutMs = timeoutMsOf(options?.timeoutMs);
    const dir = await mkdtemp(join(tmpdir(), 'atlas-ocr-pdf-'));
    try {
      const pdfPath = join(dir, 'input.pdf');
      await writeFile(pdfPath, buffer);
      const results: OcrPdfPageResult[] = [];
      for (const page of uniquePages) {
        const prefix = `page-${page}`;
        try {
          await execFileAsync(
            'pdftoppm',
            ['-png', '-r', '150', '-f', String(page), '-l', String(page), pdfPath, join(dir, prefix)],
            { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
          );
          const entries = await readdir(dir);
          const imageFile = entries.find((name) => name.startsWith(prefix) && name.endsWith('.png'));
          if (!imageFile) {
            results.push({ page, text: '', skipped: 'error' });
            continue;
          }
          const imageBuffer = await readFile(join(dir, imageFile));
          const ocr = await this.ocrImage(imageBuffer, { timeoutMs });
          results.push({
            page,
            text: ocr.text,
            ...(ocr.skipped ? { skipped: ocr.skipped } : {}),
          });
        } catch (error) {
          results.push({ page, text: '', skipped: classifyExecError(error) });
        }
      }
      return results;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}