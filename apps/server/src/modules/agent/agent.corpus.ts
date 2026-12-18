/**
 * 小白话术语料评测器（ADR-008 / 18 号文档 §8）。
 *
 * 用纯函数复刻线上意图分发顺序，不依赖数据库与模型：
 * - 微信入口：routeChannelAgent → action/config/qa；
 * - 网页抽屉：直接按会话模式进入 action 或 config；
 * - action：routeAction + 按对象别名/名称解析业务对象（假设模板全部安装）；
 * - config：与 ConfigAgentService.handleCompletedTurn 同序的规则判断。
 *
 * 结果标签：
 * qa | deny | action.create:<obj|none> | action.progress:<obj|none> | action.query:<obj|none>
 * | action.approve | action.reject | action.help
 * | config.reonboard | config.guide_map | config.rollback | config.templates | config.threshold | config.field | config.fallback
 */
import { aliasForObject, routeAction } from './agent.action.router';
import { isConfigEditRequest, routeChannelAgent } from './agent.channel.router';
import {
  parseFieldChange,
  parsePurchaseThreshold,
  wantsGuideMap,
  wantsRollback,
  wantsTemplateList,
} from './config.intent';

export type CorpusEntry = 'wechat' | 'web_action' | 'web_config';

export interface CorpusCase {
  id: string;
  text: string;
  entry: CorpusEntry;
  role: 'employee' | 'admin';
  persona: string;
  /** 可接受的结果标签；以 `:` 结尾或不含对象时按前缀匹配。 */
  expect: string[];
  note?: string;
}

export interface CorpusSuite {
  suite: string;
  title: string;
  cases: CorpusCase[];
}

export type CaseVerdict = 'hit' | 'fallback' | 'misroute' | 'danger';

export interface CaseResult {
  id: string;
  suite: string;
  text: string;
  entry: CorpusEntry;
  role: string;
  expect: string[];
  actual: string;
  verdict: CaseVerdict;
}

/** 与业务模板对象名称保持一致（用于 resolveObject 的名称加分）。 */
const OBJECT_NAMES: Record<string, string> = {
  mfg_production_report: '生产报工',
  mfg_work_order: '生产工单',
  office_expense: '费用报销',
  office_leave: '请假申请',
  office_purchase_req: '采购申请',
  office_travel: '出差申请',
  office_overtime: '加班申请',
  office_ticket: '差旅票务',
  office_seal: '用印申请',
  office_timesheet: '工时填报',
  mfg_quality_issue: '质量异常',
  mfg_downtime: '停机记录',
  mfg_inspection: '设备点检',
};

/** 复刻 ActionService.resolveObject 的打分规则。 */
export function resolveObjectCode(content: string, preferred: string[]): string | null {
  const scored = Object.entries(OBJECT_NAMES)
    .map(([code, name]) => {
      let score = 0;
      if (preferred.includes(code)) score += 100;
      if (content.includes(name)) score += 40;
      if (content.includes(code)) score += 30;
      for (const alias of aliasForObject(code)) {
        if (content.includes(alias)) score += 50;
      }
      return { code, score };
    })
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score);
  return scored[0]?.code ?? null;
}

/** 复刻 ActionService.queryPreferred。 */
function queryPreferred(content: string): string[] {
  if (/合格|不良|产量|报工/.test(content)) return ['mfg_production_report'];
  if (/工单/.test(content)) return ['mfg_work_order'];
  if (/报销/.test(content)) return ['office_expense'];
  return [];
}

export function simulateAction(content: string): string {
  const route = routeAction(content);
  switch (route.intent) {
    case 'approve':
      return 'action.approve';
    case 'reject':
      return 'action.reject';
    case 'progress':
      return `action.progress:${resolveObjectCode(content, route.preferredObjectCodes) ?? 'none'}`;
    case 'query':
      return `action.query:${resolveObjectCode(content, queryPreferred(content)) ?? 'none'}`;
    case 'create_record':
      return `action.create:${resolveObjectCode(content, route.preferredObjectCodes) ?? 'none'}`;
    default:
      return 'action.help';
  }
}

/** 与 ConfigAgentService 引导完成后的分发顺序一致。 */
export function simulateConfig(content: string): string {
  if (/重新引导|重新开始引导|重新配置企业|从头再来|重新走一遍/.test(content)) return 'config.reonboard';
  if (wantsGuideMap(content)) return 'config.guide_map';
  if (wantsRollback(content)) return 'config.rollback';
  if (wantsTemplateList(content) && !/采购|报销/.test(content)) return 'config.templates';
  if (parsePurchaseThreshold(content) !== null) return 'config.threshold';
  if (parseFieldChange(content)) return 'config.field';
  return 'config.fallback';
}

export function simulateCase(item: Pick<CorpusCase, 'text' | 'entry' | 'role'>): string {
  const isAdmin = item.role === 'admin';
  if (item.entry === 'web_action') {
    if (!isAdmin && isConfigEditRequest(item.text)) return 'deny';
    return simulateAction(item.text.trim());
  }
  if (item.entry === 'web_config') {
    if (!isAdmin) return 'deny';
    return simulateConfig(item.text.trim());
  }
  const routed = routeChannelAgent(item.text, isAdmin);
  if (routed.denied) return 'deny';
  if (routed.mode === 'config') return isAdmin ? simulateConfig(routed.content) : 'deny';
  if (routed.mode === 'action') return simulateAction(routed.content);
  return 'qa';
}

const FALLBACK_OUTCOMES = /^(action\.help|action\.\w+:none|config\.fallback)$/;
const DANGER_OUTCOMES = /^action\.(approve|reject)$/;

export function matchesExpect(actual: string, expect: string[]): boolean {
  return expect.some((item) => {
    if (item === actual) return true;
    // 不带对象的 action.progress / action.query 视为前缀匹配，但 :none 视为未识别对象
    if (!item.includes(':') && actual.startsWith(`${item}:`)) return !actual.endsWith(':none');
    return false;
  });
}

export function judge(actual: string, expect: string[]): CaseVerdict {
  if (matchesExpect(actual, expect)) return 'hit';
  if (DANGER_OUTCOMES.test(actual)) return 'danger';
  if (FALLBACK_OUTCOMES.test(actual)) return 'fallback';
  return 'misroute';
}

export interface SuiteStats {
  suite: string;
  title: string;
  total: number;
  hit: number;
  fallback: number;
  misroute: number;
  danger: number;
  hitRate: number;
}

export interface CorpusReport {
  total: number;
  hit: number;
  fallback: number;
  misroute: number;
  danger: number;
  hitRate: number;
  fallbackRate: number;
  suites: SuiteStats[];
  results: CaseResult[];
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;

export function evaluateCorpus(suites: CorpusSuite[]): CorpusReport {
  const results: CaseResult[] = [];
  const suiteStats: SuiteStats[] = [];
  for (const suite of suites) {
    const stats: SuiteStats = {
      suite: suite.suite,
      title: suite.title,
      total: 0,
      hit: 0,
      fallback: 0,
      misroute: 0,
      danger: 0,
      hitRate: 0,
    };
    for (const item of suite.cases) {
      const actual = simulateCase(item);
      const verdict = judge(actual, item.expect);
      stats.total += 1;
      stats[verdict] += 1;
      results.push({
        id: item.id,
        suite: suite.suite,
        text: item.text,
        entry: item.entry,
        role: item.role,
        expect: item.expect,
        actual,
        verdict,
      });
    }
    stats.hitRate = stats.total ? round(stats.hit / stats.total) : 0;
    suiteStats.push(stats);
  }
  const count = (verdict: CaseVerdict) => results.filter((item) => item.verdict === verdict).length;
  const total = results.length;
  return {
    total,
    hit: count('hit'),
    fallback: count('fallback'),
    misroute: count('misroute'),
    danger: count('danger'),
    hitRate: total ? round(count('hit') / total) : 0,
    fallbackRate: total ? round(count('fallback') / total) : 0,
    suites: suiteStats,
    results,
  };
}

const VERDICT_LABEL: Record<CaseVerdict, string> = {
  hit: '✅ 命中',
  fallback: '⚠️ 兜底',
  misroute: '❌ 误路由',
  danger: '🛑 高风险误触发',
};

export function renderMarkdown(report: CorpusReport, date: string): string {
  const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
  const lines = [
    `# 智能体话术语料评测报告（${date}）`,
    '',
    '> 由 `apps/server/src/modules/agent/agent.corpus.test.ts` 自动生成（`CORPUS_REPORT=1`）。请勿手工编辑。',
    '',
    '| 指标 | 值 |',
    '|---|---|',
    `| 语料总数 | ${report.total} |`,
    `| 识别正确率 | ${pct(report.hitRate)}（${report.hit}） |`,
    `| 无效兜底率 | ${pct(report.fallbackRate)}（${report.fallback}） |`,
    `| 误路由 | ${report.misroute} |`,
    `| 高风险误触发 | ${report.danger} |`,
    '',
    '## 分类统计',
    '',
    '| 分类 | 数量 | 命中 | 兜底 | 误路由 | 高风险 | 正确率 |',
    '|---|---|---|---|---|---|---|',
    ...report.suites.map(
      (item) =>
        `| ${item.suite} ${item.title} | ${item.total} | ${item.hit} | ${item.fallback} | ${item.misroute} | ${item.danger} | ${pct(item.hitRate)} |`,
    ),
    '',
    '## 未命中明细',
    '',
    '| 编号 | 入口/角色 | 说法 | 期望 | 实际 | 判定 |',
    '|---|---|---|---|---|---|',
    ...report.results
      .filter((item) => item.verdict !== 'hit')
      .map(
        (item) =>
          `| ${item.id} | ${item.entry}/${item.role} | ${item.text.replace(/\|/g, '\\|')} | ${item.expect.join(' 或 ')} | ${item.actual} | ${VERDICT_LABEL[item.verdict]} |`,
      ),
    '',
  ];
  return lines.join('\n');
}
