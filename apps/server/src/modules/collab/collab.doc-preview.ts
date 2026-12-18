import mammoth from 'mammoth';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import * as XLSX from 'xlsx';

const MAX_TEXT_CHARS = 120_000;
const MAX_SHEETS = 20;
const MAX_ROWS = 200;
const MAX_COLS = 50;
const MAX_CELL_CHARS = 500;

export type DocumentPreview =
  | { kind: 'pdf'; text: string; pageCount: number; truncated: boolean }
  | { kind: 'docx'; text: string; truncated: boolean }
  | {
      kind: 'xlsx';
      sheets: Array<{ name: string; rows: string[][] }>;
      truncated: boolean;
    }
  | { kind: 'image'; mimeType: string }
  | { kind: 'text'; text: string; truncated: boolean }
  | { kind: 'unsupported'; message: string };

function clipText(value: string): { text: string; truncated: boolean } {
  const normalized = value.replaceAll('\u0000', '').replace(/\r\n/g, '\n');
  if (normalized.length <= MAX_TEXT_CHARS) return { text: normalized, truncated: false };
  return { text: normalized.slice(0, MAX_TEXT_CHARS), truncated: true };
}

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text;
}

/**
 * 服务端安全解析预览内容：PDF/DOCX 只输出纯文本，XLSX 输出二维表格，
 * 图片返回受控内容地址，其余类型降级为下载提示；不向前端返回可执行 HTML。
 */
export async function extractDocumentPreview(
  filename: string,
  mimeType: string,
  buffer: Buffer,
): Promise<DocumentPreview> {
  const mime = mimeType.toLowerCase();
  try {
    if (mime === 'application/pdf') {
      const parsed = await pdfParse(buffer);
      const clipped = clipText(parsed.text ?? '');
      return {
        kind: 'pdf',
        text: clipped.text,
        pageCount: Number(parsed.numpages) || 0,
        truncated: clipped.truncated,
      };
    }
    if (
      mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      mime === 'application/msword'
    ) {
      if (mime === 'application/msword') {
        return { kind: 'unsupported', message: '旧版 .doc 暂不支持在线预览，请下载查看' };
      }
      const parsed = await mammoth.extractRawText({ buffer });
      const clipped = clipText(parsed.value ?? '');
      return { kind: 'docx', text: clipped.text, truncated: clipped.truncated };
    }
    if (
      mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      mime === 'application/vnd.ms-excel'
    ) {
      if (mime === 'application/vnd.ms-excel') {
        return { kind: 'unsupported', message: '旧版 .xls 暂不支持在线预览，请下载查看' };
      }
      const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true, cellFormula: false });
      let truncated = false;
      const sheets: Array<{ name: string; rows: string[][] }> = [];
      for (const sheetName of workbook.SheetNames.slice(0, MAX_SHEETS)) {
        const sheet = workbook.Sheets[sheetName];
        if (!sheet) continue;
        const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
          header: 1,
          defval: '',
          raw: false,
          blankrows: false,
        });
        if (rawRows.length > MAX_ROWS) truncated = true;
        const rows = rawRows.slice(0, MAX_ROWS).map((row) => {
          const cells = Array.isArray(row) ? row : [];
          if (cells.length > MAX_COLS) truncated = true;
          return cells.slice(0, MAX_COLS).map(cellToString);
        });
        sheets.push({ name: sheetName, rows });
      }
      if (workbook.SheetNames.length > MAX_SHEETS) truncated = true;
      return { kind: 'xlsx', sheets, truncated };
    }
    if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/gif' || mime === 'image/webp') {
      return { kind: 'image', mimeType: mime };
    }
    if (
      mime.startsWith('text/') ||
      mime === 'application/json' ||
      /\.(txt|csv|md|json)$/i.test(filename)
    ) {
      const clipped = clipText(buffer.toString('utf8'));
      return { kind: 'text', text: clipped.text, truncated: clipped.truncated };
    }
    return { kind: 'unsupported', message: '当前文件类型暂不支持在线预览，请下载查看' };
  } catch {
    return { kind: 'unsupported', message: '文件解析失败或内容受保护，请下载查看' };
  }
}