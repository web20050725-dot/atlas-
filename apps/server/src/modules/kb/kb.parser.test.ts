import { describe, expect, it } from 'vitest';
import { assertKbFilename, parseDocument } from './kb.parser';

describe('知识库文档解析', () => {
  it('解析 Markdown 与纯文本', async () => {
    const parsed = await parseDocument('制度.md', Buffer.from('# 制度\n\n报销标准如下。', 'utf8'));
    expect(parsed.text).toContain('报销标准');
    const plain = await parseDocument('制度.txt', Buffer.from('员工手册正文', 'utf8'));
    expect(plain.text).toBe('员工手册正文');
  });

  it('拒绝不支持的知识库格式与空文本', async () => {
    expect(() => assertKbFilename('旧制度.doc')).toThrowError(/仅支持/);
    await expect(parseDocument('空白.txt', Buffer.from('   ', 'utf8'))).rejects.toThrowError(
      /未解析出可用文本/,
    );
  });
});
