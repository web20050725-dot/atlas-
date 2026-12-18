import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateCorpus,
  renderMarkdown,
  type CorpusReport,
  type CorpusSuite,
} from './agent.corpus';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const CORPUS_DIR = path.join(REPO_ROOT, 'tests/agent-corpus/cases');
const BASELINE_PATH = path.join(REPO_ROOT, 'tests/agent-corpus/baseline.json');

interface CorpusBaseline {
  version: string;
  updatedAt: string;
  total: number;
  minHitRate: number;
  maxFallbackRate: number;
  maxDanger: number;
  note?: string;
}

function loadSuites(): CorpusSuite[] {
  const files = readdirSync(CORPUS_DIR)
    .filter((name) => name.endsWith('.json') && !name.startsWith('12-'))
    .sort();
  return files.map((name) => {
    const raw = readFileSync(path.join(CORPUS_DIR, name), 'utf8');
    return JSON.parse(raw) as CorpusSuite;
  });
}

function writeReports(report: CorpusReport): void {
  const date = process.env.CORPUS_DATE ?? new Date().toISOString().slice(0, 10);
  const reportDir = path.join(REPO_ROOT, 'tests/agent-corpus/reports');
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(path.join(reportDir, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(path.join(reportDir, 'latest.md'), renderMarkdown(report, date), 'utf8');

  const docReportPath = process.env.CORPUS_DOC_OUT;
  if (docReportPath) {
    const abs = path.isAbsolute(docReportPath) ? docReportPath : path.join(REPO_ROOT, docReportPath);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, renderMarkdown(report, date), 'utf8');
  }
}

describe('智能体小白话术语料回归（ADR-008 棘轮门禁）', () => {
  const suites = loadSuites();
  const report = evaluateCorpus(suites);

  it('语料库完整且无重复编号', () => {
    const files = readdirSync(CORPUS_DIR)
      .filter((name) => name.endsWith('.json'))
      .sort();
    const allSuites = files.map((name) => {
      const raw = readFileSync(path.join(CORPUS_DIR, name), 'utf8');
      return JSON.parse(raw) as CorpusSuite;
    });
    const allIds = allSuites.flatMap((s) => s.cases.map((c) => c.id));
    expect(allSuites.length).toBeGreaterThanOrEqual(12);
    expect(allIds.length).toBeGreaterThanOrEqual(150);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it('评测指标不低于 baseline.json 棘轮水位', () => {
    if (process.env.CORPUS_REPORT === '1') {
      writeReports(report);
    }

    if (!existsSync(BASELINE_PATH)) {
      if (process.env.CORPUS_UPDATE_BASELINE === '1') {
        const baseline: CorpusBaseline = {
          version: 'v0',
          updatedAt: new Date().toISOString().slice(0, 10),
          total: report.total,
          minHitRate: report.hitRate,
          maxFallbackRate: report.fallbackRate,
          maxDanger: report.danger,
          note: 'E01 首轮基线，后续改进只能抬高 minHitRate、降低 maxFallbackRate 与 maxDanger',
        };
        writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
        return;
      }
      throw new Error(`缺少基线文件：${BASELINE_PATH}，请设置 CORPUS_UPDATE_BASELINE=1 生成`);
    }

    const baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as CorpusBaseline;
    expect(
      report.hitRate,
      `识别正确率 ${(report.hitRate * 100).toFixed(1)}% 低于基线 ${(baseline.minHitRate * 100).toFixed(1)}%`,
    ).toBeGreaterThanOrEqual(baseline.minHitRate);
    expect(
      report.fallbackRate,
      `无效兜底率 ${(report.fallbackRate * 100).toFixed(1)}% 高于基线 ${(baseline.maxFallbackRate * 100).toFixed(1)}%`,
    ).toBeLessThanOrEqual(baseline.maxFallbackRate);
    expect(
      report.danger,
      `高风险误触发 ${report.danger} 条高于基线 ${baseline.maxDanger} 条`,
    ).toBeLessThanOrEqual(baseline.maxDanger);
  });
});
