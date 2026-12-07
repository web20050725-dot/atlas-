import { extname } from 'node:path';
import { AppException, ERROR_CODES } from '@atlas/shared-types';

export type FileKind = 'image' | 'pdf' | 'zip' | 'ole' | 'text' | 'video' | 'audio';

export interface FileTypeDefinition {
  mimeType: string;
  kind: FileKind;
}

export interface InspectedUpload {
  filename: string;
  extension: string;
  mimeType: string;
  kind: FileKind;
  size: number;
}

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const DOCUMENT_MAX_BYTES = 20 * 1024 * 1024;

const BLOCKED_EXTENSIONS = new Set([
  '.exe',
  '.sh',
  '.bash',
  '.zsh',
  '.bat',
  '.cmd',
  '.com',
  '.scr',
  '.msi',
  '.dll',
  '.so',
  '.dylib',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.tsx',
  '.php',
  '.py',
  '.rb',
  '.pl',
  '.ps1',
  '.vbs',
  '.vbe',
  '.wsf',
  '.jar',
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.xml',
  '.xsl',
  '.xslt',
  '.docm',
  '.xlsm',
  '.pptm',
  '.hta',
  '.lnk',
  '.reg',
  '.apk',
  '.dmg',
  '.pkg',
  '.deb',
  '.rpm',
  '.app',
  '.cpl',
]);

const ALLOWED_EXTENSIONS: Record<string, FileTypeDefinition> = {
  '.jpg': { mimeType: 'image/jpeg', kind: 'image' },
  '.jpeg': { mimeType: 'image/jpeg', kind: 'image' },
  '.png': { mimeType: 'image/png', kind: 'image' },
  '.gif': { mimeType: 'image/gif', kind: 'image' },
  '.webp': { mimeType: 'image/webp', kind: 'image' },
  '.pdf': { mimeType: 'application/pdf', kind: 'pdf' },
  '.doc': { mimeType: 'application/msword', kind: 'ole' },
  '.xls': { mimeType: 'application/vnd.ms-excel', kind: 'ole' },
  '.ppt': { mimeType: 'application/vnd.ms-powerpoint', kind: 'ole' },
  '.docx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    kind: 'zip',
  },
  '.xlsx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    kind: 'zip',
  },
  '.pptx': {
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    kind: 'zip',
  },
  '.txt': { mimeType: 'text/plain', kind: 'text' },
  '.csv': { mimeType: 'text/csv', kind: 'text' },
  '.md': { mimeType: 'text/markdown', kind: 'text' },
  '.json': { mimeType: 'application/json', kind: 'text' },
  '.mp4': { mimeType: 'video/mp4', kind: 'video' },
  '.mp3': { mimeType: 'audio/mpeg', kind: 'audio' },
};

interface MagicResult {
  kind: FileKind;
  mimeType: string;
}

function startsWith(buffer: Buffer, bytes: readonly number[]): boolean {
  if (buffer.length < bytes.length) return false;
  return bytes.every((byte, index) => buffer[index] === byte);
}

function isUtf8Text(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  if (sample.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample);
    return true;
  } catch {
    return false;
  }
}

/** 仅依据真实文件头识别类型，不信任客户端传入的 MIME 与后缀。 */
export function detectMagic(buffer: Buffer): MagicResult | null {
  if (startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: 'image', mimeType: 'image/png' };
  }
  if (startsWith(buffer, [0xff, 0xd8, 0xff])) {
    return { kind: 'image', mimeType: 'image/jpeg' };
  }
  if (buffer.subarray(0, 6).toString('ascii') === 'GIF87a') {
    return { kind: 'image', mimeType: 'image/gif' };
  }
  if (buffer.subarray(0, 6).toString('ascii') === 'GIF89a') {
    return { kind: 'image', mimeType: 'image/gif' };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { kind: 'image', mimeType: 'image/webp' };
  }
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { kind: 'pdf', mimeType: 'application/pdf' };
  }
  if (startsWith(buffer, [0x50, 0x4b, 0x03, 0x04])) {
    return { kind: 'zip', mimeType: 'application/zip' };
  }
  if (
    startsWith(buffer, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWith(buffer, [0x50, 0x4b, 0x07, 0x08])
  ) {
    return { kind: 'zip', mimeType: 'application/zip' };
  }
  if (startsWith(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return { kind: 'ole', mimeType: 'application/x-ole-storage' };
  }
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { kind: 'video', mimeType: 'video/mp4' };
  }
  if (
    buffer.subarray(0, 3).toString('ascii') === 'ID3' ||
    startsWith(buffer, [0xff, 0xfb]) ||
    startsWith(buffer, [0xff, 0xf3]) ||
    startsWith(buffer, [0xff, 0xf2])
  ) {
    return { kind: 'audio', mimeType: 'audio/mpeg' };
  }
  if (isUtf8Text(buffer)) {
    return { kind: 'text', mimeType: 'text/plain' };
  }
  return null;
}

/** 去掉路径、控制字符与超长字节，保留扩展名。 */
export function sanitizeFilename(input: string): string {
  const base = input.replace(/\\/g, '/').split('/').pop() ?? '';
  const cleaned = Array.from(base)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f && char !== '"';
    })
    .join('')
    .trim();
  const fallback = cleaned || 'file';
  if (Buffer.byteLength(fallback, 'utf8') <= 180) {
    return fallback.length > 0 ? fallback : 'file';
  }
  const extension = extname(fallback);
  let stem = fallback.slice(0, Math.max(0, fallback.length - extension.length));
  while (stem.length > 0 && Buffer.byteLength(`${stem}${extension}`, 'utf8') > 180) {
    stem = stem.slice(0, -1);
  }
  return `${stem || 'file'}${extension}`;
}

/** 校验后缀、大小与真实文件头，返回可信的 MIME 与存储大小。 */
export function inspectUpload(rawFilename: string, buffer: Buffer): InspectedUpload {
  const filename = sanitizeFilename(rawFilename);
  const extension = extname(filename).toLowerCase();

  if (BLOCKED_EXTENSIONS.has(extension)) {
    throw new AppException(
      ERROR_CODES.FILE_TYPE_NOT_ALLOWED,
      `不允许上传该类型文件：${extension || '未知后缀'}`,
      400,
    );
  }

  const definition = ALLOWED_EXTENSIONS[extension];
  if (!definition) {
    throw new AppException(
      ERROR_CODES.FILE_TYPE_NOT_ALLOWED,
      `不支持的文件类型：${extension || '未知后缀'}`,
      400,
    );
  }

  if (buffer.length === 0) {
    throw new AppException(ERROR_CODES.VALIDATION_FAILED, '上传文件为空', 400);
  }

  const limit = definition.kind === 'image' ? IMAGE_MAX_BYTES : DOCUMENT_MAX_BYTES;
  if (buffer.length > limit) {
    throw new AppException(
      ERROR_CODES.FILE_TOO_LARGE,
      `文件大小超过限制（最大 ${Math.floor(limit / 1024 / 1024)} MB）`,
      413,
      { maxBytes: limit, actualBytes: buffer.length },
    );
  }

  const magic = detectMagic(buffer);
  if (!magic || magic.kind !== definition.kind) {
    throw new AppException(ERROR_CODES.FILE_TYPE_NOT_ALLOWED, '文件真实内容与扩展名不匹配', 400, {
      extension,
      detected: magic?.mimeType ?? 'unknown',
    });
  }

  return {
    filename,
    extension,
    mimeType: definition.mimeType,
    kind: definition.kind,
    size: buffer.length,
  };
}
