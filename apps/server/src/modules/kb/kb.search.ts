const CJK_PATTERN = /[\u3400-\u9fff]/;

/** 高频疑问/连接停用二元组，过滤后避免挤占长复合问句的有效检索名额。 */
const STOP_BIGRAMS = new Set([
  '如果',
  '请问',
  '一下',
  '怎么',
  '什么',
  '多少',
  '需要',
  '可以',
  '能否',
  '是否',
  '我们',
  '公司',
  '一个',
  '这个',
  '那个',
  '如何',
]);

/**
 * 中文无空格，PostgreSQL `simple` 分词无法直接命中子串。
 * 这里按子句轮询（round-robin）生成 CJK 二元组与英文单词，确保多主题复合问句每个子问题都能命中检索词。
 */
export function searchTerms(question: string, maxTerms = 36): string[] {
  const normalized = question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!normalized) return [];
  const buckets: string[][] = [];
  for (const segment of normalized.split(/\s+/)) {
    if (!segment) continue;
    const bucket: string[] = [];
    if (CJK_PATTERN.test(segment)) {
      const chars = [...segment];
      if (chars.length === 1) {
        bucket.push(segment);
      } else {
        for (let index = 0; index < chars.length - 1; index += 1) {
          const gram = `${chars[index]}${chars[index + 1]}`;
          if (!STOP_BIGRAMS.has(gram)) bucket.push(gram);
        }
      }
    } else if (segment.length >= 2) {
      bucket.push(segment);
    }
    if (bucket.length > 0) buckets.push(bucket);
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(0, ...buckets.map((b) => b.length));
  for (let col = 0; col < maxLen && unique.length < maxTerms; col += 1) {
    for (const bucket of buckets) {
      const term = bucket[col];
      if (!term || seen.has(term)) continue;
      seen.add(term);
      unique.push(term);
      if (unique.length >= maxTerms) break;
    }
  }
  return unique;
}
