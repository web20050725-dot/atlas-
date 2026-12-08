export interface KbChunk {
  seq: number;
  sectionTitle: string;
  content: string;
}

const TARGET_MAX = 600;
const BLOCK_MAX = 500;
const OVERLAP = 80;
const MAX_CHUNKS = 5_000;

interface Section {
  title: string;
  blocks: string[];
}

function normalize(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replaceAll('\u0000', '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

function splitSections(text: string): Section[] {
  const first: Section = { title: '', blocks: [] };
  const sections: Section[] = [first];
  let current = first;
  for (const line of text.split('\n')) {
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line.trim());
    if (heading) {
      current = { title: heading[2]?.trim() ?? '', blocks: [] };
      sections.push(current);
      continue;
    }
    current.blocks.push(line);
  }
  return sections.filter((section) => section.title || section.blocks.some((line) => line.trim()));
}

function splitLongBlock(block: string): string[] {
  if (block.length <= BLOCK_MAX) return [block];
  const pieces: string[] = [];
  let remaining = block;
  while (remaining.length > BLOCK_MAX) {
    const window = remaining.slice(0, BLOCK_MAX);
    const cut = Math.max(
      window.lastIndexOf('。'),
      window.lastIndexOf('！'),
      window.lastIndexOf('？'),
      window.lastIndexOf('；'),
      window.lastIndexOf('\n'),
    );
    const end = cut >= BLOCK_MAX / 2 ? cut + 1 : BLOCK_MAX;
    pieces.push(remaining.slice(0, end).trim());
    remaining = remaining.slice(end).trim();
  }
  if (remaining) pieces.push(remaining);
  return pieces.filter(Boolean);
}

/**
 * 标题分层 + 段落聚合切块：
 * - 目标 400–600 字，块间重叠 80 字，避免跨标题污染；
 * - 表格按行保留，超长段落按句号/分号/换行切分；
 * - 不引入随机性，测试与重嵌入可复现。
 */
export function chunkDocument(raw: string): KbChunk[] {
  const text = normalize(raw);
  if (!text) return [];

  const chunks: KbChunk[] = [];
  let seq = 0;
  for (const section of splitSections(text)) {
    const blocks = section.blocks
      .join('\n')
      .split(/\n{2,}/)
      .map((block) => block.trim())
      .filter(Boolean)
      .flatMap(splitLongBlock);

    let buffer = '';
    for (const block of blocks) {
      if (!buffer) {
        buffer = block;
        continue;
      }
      const separator = buffer.endsWith('\n') ? '' : '\n\n';
      if (buffer.length + separator.length + block.length <= TARGET_MAX) {
        buffer += `${separator}${block}`;
        continue;
      }
      const content = buffer.trim();
      if (content) {
        chunks.push({ seq: seq++, sectionTitle: section.title, content });
      }
      const overlap = content.length > OVERLAP ? content.slice(-OVERLAP) : '';
      const candidate = overlap ? `${overlap}\n\n${block}` : block;
      buffer = candidate.length <= TARGET_MAX ? candidate : block;
      if (chunks.length >= MAX_CHUNKS) break;
    }

    const content = buffer.trim();
    if (content) {
      const previous = chunks[chunks.length - 1];
      if (
        previous &&
        content.length < OVERLAP * 2 &&
        previous.sectionTitle === section.title &&
        previous.content.length + content.length + 2 <= TARGET_MAX
      ) {
        previous.content = `${previous.content}\n\n${content}`;
      } else {
        chunks.push({ seq: seq++, sectionTitle: section.title, content });
      }
    }
    if (chunks.length >= MAX_CHUNKS) break;
  }

  return chunks.slice(0, MAX_CHUNKS);
}
