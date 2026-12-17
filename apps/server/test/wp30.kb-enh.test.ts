import { describe, expect, it } from 'vitest';
import {
  buildImageChunk,
  detectScannedPdfPages,
  extractMarkdownImages,
  isScreenshotImage,
  parseImageDataUri,
  sanitizeKbRetrievalSettings,
  stripMarkdownImages,
} from '../src/modules/kb/kb.ocr';
import { collectImages, rerankHits } from '../src/modules/kb/kb.retrieval';
import {
  buildRunComparison,
  evaluateCitations,
  evaluateRetrievalCase,
} from '../src/modules/kb/kb.eval';
import { rrfMerge } from '../src/modules/kb/kb.service';
import type { RetrievedChunk } from '../src/modules/kb/kb.repository';

function hit(partial: Partial<RetrievedChunk> & { chunkId: string }): RetrievedChunk {
  return {
    docId: 'doc-1',
    title: '制度文档',
    category: 'public',
    sectionTitle: '条款',
    content: '内容',
    score: 0.5,
    ...partial,
  };
}

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('WP-30 多模态知识库纯函数', () => {
  it('提取并剥离 Markdown 图片，保留 caption 且支持 data URI', () => {
    const markdown = `# 报表说明\n\n正文一。\n\n![系统截图](${PNG_1X1})\n\n正文二。`;
    const images = extractMarkdownImages(markdown);
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ alt: '系统截图', src: PNG_1X1 });
    const stripped = stripMarkdownImages(markdown);
    expect(stripped).not.toContain('data:image');
    expect(stripped).toContain('系统截图');
    expect(stripped).toContain('正文一。');
    const parsed = parseImageDataUri(PNG_1X1);
    expect(parsed?.mimeType).toBe('image/png');
    expect(parsed?.extension).toBe('.png');
    expect(parsed?.buffer.length).toBeGreaterThan(0);
    expect(parseImageDataUri('https://example.com/a.png')).toBeNull();
  });

  it('识别截图并按时间/字符阈值检测扫描 PDF 页', () => {
    expect(isScreenshotImage('后台截图', '')).toBe(true);
    expect(isScreenshotImage('Dashboard 演示', '')).toBe(true);
    expect(isScreenshotImage('二维码说明', 'qr.png')).toBe(false);
    expect(detectScannedPdfPages(3, '这是一页很长的可提取文本'.repeat(20))).toEqual([]);
    expect(detectScannedPdfPages(3, '')).toEqual([1, 2, 3]);
    expect(detectScannedPdfPages(30, '')).toHaveLength(20);
  });

  it('OCR 防向量污染策略：auto 元数据隔离、caption_only 不 OCR、full 并入正文', () => {
    const auto = buildImageChunk({
      title: '演示手册',
      alt: '系统截图',
      imageUrl: '/api/v1/files/x',
      isScreenshot: true,
      ocrText: '演示销售额 999 万',
      policy: 'auto',
    });
    expect(auto.content).toBe('系统截图');
    expect(auto.metadata.ocr_text).toBe('演示销售额 999 万');
    expect(auto.metadata.is_screenshot).toBe(true);
    expect(auto.embedContent).toBe(true);

    const captionOnly = buildImageChunk({
      title: '演示手册',
      alt: '',
      isScreenshot: true,
      ocrText: '不会写入',
      policy: 'caption_only',
    });
    expect(captionOnly.content).toBe('[图片] 演示手册');
    expect(captionOnly.metadata.ocr_text).toBe('');
    expect(captionOnly.metadata.ocr_status).toBe('policy_caption_only');
    expect(captionOnly.embedContent).toBe(false);

    const full = buildImageChunk({
      title: '扫描说明',
      alt: '流程',
      isScreenshot: false,
      ocrText: '审批流程：提交后 3 个工作日完成',
      policy: 'full',
    });
    expect(full.content).toContain('审批流程：提交后 3 个工作日完成');
    expect(full.embedContent).toBe(true);
  });

  it('检索设置清洗边界值', () => {
    expect(sanitizeKbRetrievalSettings(null)).toEqual({
      ocrPolicy: 'auto',
      screenshotScoreFactor: 0.5,
      queryRewriteEnabled: false,
      rerankEnabled: false,
      visionEnabled: false,
      ocrTimeoutMs: 8_000,
    });
    const sanitized = sanitizeKbRetrievalSettings({
      ocrPolicy: 'full',
      screenshotScoreFactor: 9,
      queryRewriteEnabled: true,
      rerankEnabled: 'yes',
      visionEnabled: true,
      ocrTimeoutMs: 999_999,
    });
    expect(sanitized).toMatchObject({
      ocrPolicy: 'full',
      screenshotScoreFactor: 1,
      queryRewriteEnabled: true,
      rerankEnabled: false,
      visionEnabled: true,
      ocrTimeoutMs: 30_000,
    });
  });

  it('RRF 融合按截图折减系数降低贡献，rerank 按词覆盖率重排', () => {
    const normal = hit({ chunkId: 'normal', content: '报销标准 500 元', score: 0.01 });
    const screenshot = hit({
      chunkId: 'shot',
      content: '报销标准 500 元 演示数据',
      score: 0.01,
      isScreenshot: true,
      scoreFactor: 0.5,
    });
    const merged = rrfMerge([[screenshot], [normal]]);
    expect(merged.map((item) => item.chunkId)).toEqual(['normal', 'shot']);
    expect(merged[1]?.score).toBeCloseTo(merged[0]!.score * 0.5, 6);

    const reranked = rerankHits('差旅报销高铁标准', [
      hit({ chunkId: 'a', content: '无关的办公室绿植养护说明', score: 0.9 }),
      hit({ chunkId: 'b', content: '差旅报销：高铁二等座实报实销', score: 0.5 }),
    ]);
    expect(reranked[0]?.chunkId).toBe('b');
  });

  it('collectImages 去重回传图片并带上来源', () => {
    const hits = [
      hit({ chunkId: '1', imageUrl: '/api/v1/files/a', imageAlt: '流程图', kind: 'image' }),
      hit({ chunkId: '2', imageUrl: '/api/v1/files/a', kind: 'image' }),
      hit({ chunkId: '3', imageUrl: '/api/v1/files/b', title: '说明' }),
      hit({ chunkId: '4', imageUrl: '/api/v1/files/c' }),
      hit({ chunkId: '5', imageUrl: '/api/v1/files/d' }),
    ];
    const images = collectImages(hits, 3);
    expect(images.map((image) => image.url)).toEqual([
      '/api/v1/files/a',
      '/api/v1/files/b',
      '/api/v1/files/c',
    ]);
    expect(images[0]).toMatchObject({ alt: '流程图', docId: 'doc-1', sectionTitle: '条款' });
  });

  it('评测余弦：hit/recall、引用合规与历史对比', () => {
    const evalCase = {
      id: 'case-1',
      question: '差旅住宿标准',
      expectedDocIds: ['doc-1'],
      expectedKeywords: ['500'],
      topK: 2,
    };
    const evaluated = evaluateRetrievalCase({
      evalCase,
      hits: [
        hit({ chunkId: 'c1', docId: 'doc-1', content: '住宿标准 500 元', score: 0.8 }),
        hit({ chunkId: 'c2', docId: 'doc-2', content: '其他', score: 0.2 }),
      ],
      latencyMs: 12,
    });
    expect(evaluated.hit).toBe(true);
    expect(evaluated.recallAtK).toBe(1);
    expect(evaluated.hits).toHaveLength(2);

    const keywordOnly = evaluateRetrievalCase({
      evalCase: { ...evalCase, expectedDocIds: [] },
      hits: [hit({ chunkId: 'c3', ocrText: '住宿 500 元', content: '' })],
      latencyMs: 5,
    });
    expect(keywordOnly.hit).toBe(true);

    const missed = evaluateRetrievalCase({
      evalCase,
      hits: [hit({ chunkId: 'c4', docId: 'doc-x', content: '无关', title: '其他' })],
      latencyMs: 8,
    });
    expect(missed.hit).toBe(false);
    expect(missed.recallAtK).toBe(0);

    expect(
      evaluateCitations({ hits: [hit({ chunkId: 'x' })], answer: '答案 [1]', invalidCitations: [], redactedTitles: [] }),
    ).toBe(true);
    expect(
      evaluateCitations({ hits: [hit({ chunkId: 'x' })], answer: '无引用', invalidCitations: [], redactedTitles: [] }),
    ).toBe(false);
    expect(
      evaluateCitations({ hits: [], answer: '未命中', invalidCitations: [], redactedTitles: [] }),
    ).toBe(true);

    const noPrev = buildRunComparison({
      current: { hitRate: 0.5, recallAtK: 0.5, citationComplianceRate: 1, avgLatencyMs: 20 },
      previous: null,
    });
    expect(noPrev.previousRunId).toBeNull();
    const compared = buildRunComparison({
      current: { hitRate: 0.9, recallAtK: 0.85, citationComplianceRate: 0.8, avgLatencyMs: 30 },
      previous: {
        id: 'run-0',
        createdAt: '2026-12-17T01:00:00.000Z',
        hitRate: 0.8,
        recallAtK: 0.75,
        citationComplianceRate: 0.9,
        avgLatencyMs: 25,
      },
    });
    expect(compared.previousRunId).toBe('run-0');
    expect(compared.delta).toEqual({
      hitRate: 0.1,
      recallAtK: 0.1,
      citationComplianceRate: -0.1,
      avgLatencyMs: 5,
    });
  });
});