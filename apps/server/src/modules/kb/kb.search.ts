const CJK_PATTERN = /[\u3400-\u9fff]/;

/**
 * 中文无空格，PostgreSQL `simple` 分词无法直接命中子串。
 * 这里生成 CJK 二元组（bi-gram）与英文单词作为检索词，服务端参数化查询，不拼接 SQL。
 */
export function searchTerms(question: string, maxTerms = 20): string[] {
  const normalized = question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!normalized) return [];
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const segment of normalized.split(/\s+/)) {
    if (!segment) continue;
    if (CJK_PATTERN.test(segment)) {
      const chars = [...segment];
      if (chars.length === 1) {
        terms.push(segment);
      } else {
        for (let index = 0; index < chars.length - 1; index += 1) {
          terms.push(`${chars[index]}${chars[index + 1]}`);
        }
      }
    } else if (segment.length >= 2) {
      terms.push(segment);
    }
  }
  const unique: string[] = [];
  for (const term of terms) {
    if (seen.has(term)) continue;
    seen.add(term);
    unique.push(term);
    if (unique.length >= maxTerms) break;
  }
  return unique;
}
