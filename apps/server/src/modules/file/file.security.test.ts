import { describe, expect, it } from 'vitest';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import {
  DOCUMENT_MAX_BYTES,
  IMAGE_MAX_BYTES,
  detectMagic,
  inspectUpload,
  sanitizeFilename,
} from './file.security';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nK0AAAAASUVORK5CYII=',
  'base64',
);

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
    throw new Error('预期抛出 AppException');
  } catch (error) {
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).code).toBe(code);
  }
}

describe('文件上传安全校验', () => {
  it('按真实魔数识别图片并清理路径与文件名', () => {
    expect(detectMagic(PNG_1X1)?.mimeType).toBe('image/png');
    const result = inspectUpload('../../资料/logo.png', PNG_1X1);
    expect(result.filename).toBe('logo.png');
    expect(result.extension).toBe('.png');
    expect(result.mimeType).toBe('image/png');
    expect(result.kind).toBe('image');
  });

  it('拒绝可执行脚本后缀，即使内容伪装成图片', () => {
    expectCode(() => inspectUpload('payload.exe', PNG_1X1), ERROR_CODES.FILE_TYPE_NOT_ALLOWED);
    expectCode(
      () => inspectUpload('payload.svg', Buffer.from('<svg></svg>')),
      ERROR_CODES.FILE_TYPE_NOT_ALLOWED,
    );
  });

  it('拒绝扩展名与真实文件头不一致的上传', () => {
    expectCode(
      () => inspectUpload('fake.png', Buffer.from('%PDF-1.7\n%fake')),
      ERROR_CODES.FILE_TYPE_NOT_ALLOWED,
    );
    expectCode(() => inspectUpload('fake.pdf', PNG_1X1), ERROR_CODES.FILE_TYPE_NOT_ALLOWED);
  });

  it('接受 Office Open XML 与 PDF 文档', () => {
    const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(32)]);
    expect(inspectUpload('合同.docx', docx).mimeType).toContain('wordprocessingml');
    expect(inspectUpload('报价.pdf', Buffer.from('%PDF-1.7\n%%EOF')).mimeType).toBe(
      'application/pdf',
    );
  });

  it('按图片 10 MB、普通文档 20 MB 限制大小', () => {
    const oversizedImage = Buffer.concat([PNG_1X1, Buffer.alloc(IMAGE_MAX_BYTES)]);
    expectCode(() => inspectUpload('large.png', oversizedImage), ERROR_CODES.FILE_TOO_LARGE);

    const oversizedDoc = Buffer.concat([
      Buffer.from('%PDF-1.7\n'),
      Buffer.alloc(DOCUMENT_MAX_BYTES),
    ]);
    expectCode(() => inspectUpload('large.pdf', oversizedDoc), ERROR_CODES.FILE_TOO_LARGE);
  });

  it('去掉控制字符并保留扩展名', () => {
    expect(sanitizeFilename('a\u0000b\u001f.png')).toBe('ab.png');
    expect(sanitizeFilename('///')).toBe('file');
  });
});
