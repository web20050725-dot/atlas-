import { extname } from 'node:path';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import mammoth from 'mammoth';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import * as XLSX from 'xlsx';

export const KB_SUPPORTED_EXTENSIONS = ['.md', '.txt', '.pdf', '.docx', '.xlsx'] as const;

export interface ParsedDocument {
  text: string;
  sectionCount: number;
}

function extensionOf(filename: string): string {
  return extname(filename).toLowerCase();
}

export function assertKbFilename(filename: string): void {
  const extension = extensionOf(filename);
  if (!(KB_SUPPORTED_EXTENSIONS as readonly string[]).includes(extension)) {
    throw new AppException(
      ERROR_CODES.KB_PARSE_FAILED,
      `知识库仅支持 ${KB_SUPPORTED_EXTENSIONS.join(' / ')}`,
      400,
    );
  }
}

/**
 * 文档解析统一出口。解析失败只抛 KB_PARSE_FAILED，不把第三方解析器堆栈暴露给前端。
 */
export async function parseDocument(filename: string, buffer: Buffer): Promise<ParsedDocument> {
  assertKbFilename(filename);
  const extension = extensionOf(filename);
  let text: string;
  let sectionCount = 1;
  try {
    if (extension === '.md' || extension === '.txt') {
      text = buffer.toString('utf8');
    } else if (extension === '.pdf') {
      const parsed = await pdfParse(buffer);
      text = parsed.text;
      sectionCount = parsed.numpages || 1;
    } else if (extension === '.docx') {
      const parsed = await mammoth.extractRawText({ buffer });
      text = parsed.value;
      sectionCount = parsed.messages.filter((message) => message.type === 'warning').length + 1;
    } else {
      const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
      const sheets: string[] = [];
      for (const sheetName of workbook.SheetNames.slice(0, 50)) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) continue;
        const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false }).trim();
        if (csv) sheets.push(`# ${sheetName}\n${csv}`);
      }
      text = sheets.join('\n\n');
      sectionCount = sheets.length || 1;
    }
  } catch (error) {
    throw new AppException(
      ERROR_CODES.KB_PARSE_FAILED,
      `文档解析失败：${error instanceof Error ? error.message.slice(0, 120) : '未知错误'}`,
      400,
    );
  }

  const normalized = text.replaceAll('\u0000', '').trim();
  if (!normalized) {
    // WP-30：纯扫描 PDF 允许主正文为空，后续由 kb-ocr 队列异步回填 OCR 分片。
    if (extension === '.pdf') {
      return { text: '', sectionCount: Math.max(sectionCount, 1) };
    }
    throw new AppException(ERROR_CODES.KB_PARSE_FAILED, '文档未解析出可用文本', 400);
  }
  return { text: normalized, sectionCount };
}
