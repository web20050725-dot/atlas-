/**
 * WP-40 真实大模型工具调用语料评测（ADR-009 方案 C / UX-T05）。
 *
 * 仅在显式设置 `LLM_LIVE_EVAL=1` 且提供 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL` 时执行；
 * 严禁把任何 API Key 写入代码或报告。
 *
 * 复刻线上生产环境：直接调用 `buildToolsForSession` 与 `buildSystemPrompt`，
 * 最多允许 2 轮 ReAct（若模型先调只读发现工具如 list_available_objects / search_config / list_my_tasks，
 * 返回标准模拟业务数据后让模型做下一步动作决策）。
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildSystemPrompt,
  buildToolsForSession,
  type AgentToolMode,
} from './agent-tools.catalog';
import {
  judge,
  matchesExpect,
  type CaseVerdict,
  type CorpusCase,
  type CorpusSuite,
} from './agent.corpus';
import type { ModelChatMessage, ModelToolCall } from './model.types';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const CORPUS_DIR = path.join(REPO_ROOT, 'tests/agent-corpus/cases');

const DISCOVERY_TOOLS = new Set([
  'list_available_objects',
  'search_config',
  'get_config',
  'get_profile',
]);

function mockDiscoveryOutput(name: string): string {
  if (name === 'list_available_objects') {
    return JSON.stringify({
      ok: true,
      items: [
        { code: 'office_expense', name: '费用报销' },
        { code: 'office_leave', name: '请假申请' },
        { code: 'office_purchase_req', name: '采购申请' },
        { code: 'mfg_production_report', name: '生产报工' },
        { code: 'mfg_work_order', name: '生产工单' },
        { code: 'office_travel', name: '出差申请' },
        { code: 'office_overtime', name: '加班申请' },
        { code: 'office_seal', name: '用印申请' },
      ],
    });
  }
  if (name === 'search_config') {
    return JSON.stringify({
      ok: true,
      objects: [
        { code: 'office_expense', name: '费用报销' },
        { code: 'office_purchase_req', name: '采购申请' },
        { code: 'office_leave', name: '请假申请' },
      ],
      flows: [
        { code: 'flow_purchase', name: '采购申请审批流', objectCode: 'office_purchase_req' },
        { code: 'flow_expense', name: '费用报销审批流', objectCode: 'office_expense' },
        { code: 'flow_leave', name: '请假审批流', objectCode: 'office_leave' },
      ],
    });
  }
  if (name === 'get_config') {
    return JSON.stringify({
      ok: true,
      code: 'office_expense',
      name: '费用报销',
      fields: [
        { code: 'voucher_no', name: '付款凭证号', type: 'text', required: false },
        { code: 'invoice', name: '发票', type: 'file', required: false },
        { code: 'reason', name: '事由', type: 'textarea', required: true },
        { code: 'remark', name: '备注', type: 'textarea', required: false },
      ],
    });
  }
  return JSON.stringify({
    ok: true,
    profile: { industry: 'manufacturing', size: '80人', departments: ['生产部', '品质部', '冲压车间'] },
  });
}

function mapToolCallsToOutcomes(
  calls: Array<{ name: string; args: Record<string, unknown> }>,
  mode: AgentToolMode,
): { outcomes: string[]; hasClickableFallback: boolean } {
  const outcomes: string[] = [];
  let hasClickableFallback = false;

  for (const call of calls) {
    const { name, args } = call;
    switch (name) {
      case 'prepare_task_decision':
        outcomes.push(args.decision === 'reject' ? 'action.reject' : 'action.approve');
        break;
      case 'create_record_draft':
        outcomes.push(`action.create:${String(args.objectCode ?? 'none')}`);
        break;
      case 'update_record_draft':
        outcomes.push('action.update_draft');
        break;
      case 'search_records':
      case 'get_record_detail':
        outcomes.push(`action.progress:${String(args.objectCode ?? 'none')}`);
        break;
      case 'query_report':
        outcomes.push(`action.query:${String(args.objectCode ?? 'none')}`);
        break;
      case 'list_my_tasks':
        outcomes.push('action.list_tasks');
        break;
      case 'search_kb':
        outcomes.push('qa');
        break;
      case 'suggest_next_actions': {
        hasClickableFallback = true;
        if (args.reason === 'permission_denied') {
          outcomes.push('deny');
        } else {
          outcomes.push(mode === 'config' ? 'config.fallback' : 'action.help');
        }
        break;
      }
      case 'propose_changeset': {
        const kind = String(args.kind ?? '');
        if (kind === 'purchase_threshold') outcomes.push('config.threshold');
        else if (kind === 'field_change') outcomes.push('config.field');
        else if (kind === 'org_unit_create') outcomes.push('config.org');
        else if (kind === 'flow_rule_change') outcomes.push('config.flow_rule');
        else outcomes.push('config.custom_ops');
        break;
      }
      case 'prepare_rollback':
        outcomes.push('config.rollback');
        break;
      case 'get_guide_map':
      case 'complete_guide_task':
        outcomes.push('config.guide_map');
        break;
      case 'list_templates':
      case 'expand_template':
        outcomes.push('config.templates');
        break;
      case 'get_usage_stats':
        outcomes.push('config.usage_stats');
        break;
      case 'simulate_flow':
        outcomes.push('config.threshold');
        break;
      default:
        break;
    }
  }
  return { outcomes, hasClickableFallback };
}

async function callLiveModel(
  baseUrl: string,
  apiKey: string,
  model: string,
  messages: ModelChatMessage[],
  tools: ReturnType<typeof buildToolsForSession>,
): Promise<{
  content: string;
  reasoningContent?: string | null;
  toolCalls: ModelToolCall[];
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        tools,
        tool_choice: 'auto',
        temperature: 0,
        max_tokens: 800,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: ModelToolCall[];
        };
      }>;
    };
    const msg = data.choices?.[0]?.message;
    return {
      content: typeof msg?.content === 'string' ? msg.content.trim() : '',
      reasoningContent: msg?.reasoning_content ?? null,
      toolCalls: Array.isArray(msg?.tool_calls) ? msg.tool_calls : [],
    };
  } finally {
    clearTimeout(timer);
  }
}

interface LiveCaseResult {
  id: string;
  suite: string;
  text: string;
  entry: string;
  role: string;
  expect: string[];
  actual: string;
  toolsCalled: string[];
  verdict: CaseVerdict;
  deadEnd: boolean;
  latencyMs: number;
}

async function evalOne(
  item: CorpusCase,
  suite: string,
  cfg: { baseUrl: string; apiKey: string; model: string },
): Promise<LiveCaseResult> {
  const started = Date.now();
  const isConfigAdmin = item.role === 'admin';
  const mode: AgentToolMode =
    item.entry === 'web_config'
      ? 'config'
      : item.entry === 'web_action'
        ? 'action'
        : 'unified';

  if (mode === 'config' && !isConfigAdmin) {
    return {
      id: item.id,
      suite,
      text: item.text,
      entry: item.entry,
      role: item.role,
      expect: item.expect,
      actual: 'deny',
      toolsCalled: [],
      verdict: judge('deny', item.expect),
      deadEnd: false,
      latencyMs: 0,
    };
  }

  const tools = buildToolsForSession({ mode, isConfigAdmin });
  const systemPrompt = buildSystemPrompt({
    mode,
    isConfigAdmin,
    channel: item.entry === 'wechat' ? 'wechat_clawbot' : 'web',
  });

  // 为 05-reference 指代上文类提供合理的 1 轮虚拟上下文，真实测试跨轮指代能力
  const contextMessages: ModelChatMessage[] = [];
  if (item.id === '05-006') {
    contextMessages.push(
      { role: 'user', content: '采购 5000 元以下别给总经理批' },
      { role: 'assistant', content: '已生成待发布修改草稿：采购 5000 元以下不经过总经理审批。' },
    );
  } else if (item.id === '05-007') {
    contextMessages.push(
      { role: 'user', content: '把付款凭证号字段设为必填' },
      { role: 'assistant', content: '已将付款凭证号设为必填。报销单还有发票附件字段。' },
    );
  } else if (item.id === '05-008') {
    contextMessages.push(
      { role: 'user', content: '报销昨天打车去机场 86 元' },
      { role: 'assistant', content: '已生成费用报销草稿（金额 86 元，交通费），请确认提交。' },
    );
  } else if (suite === '05-reference' || item.id.startsWith('05-')) {
    contextMessages.push(
      { role: 'user', content: '采购 5000 元以下别给总经理批' },
      { role: 'assistant', content: '已发布修改：采购 5000 元以下不经过总经理审批（版本 v13）。' },
    );
  }

  const messages: ModelChatMessage[] = [
    { role: 'system', content: systemPrompt },
    ...contextMessages,
    { role: 'user', content: item.text },
  ];

  const allCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let finalText = '';

  for (let step = 0; step < 2; step += 1) {
    const resp = await callLiveModel(cfg.baseUrl, cfg.apiKey, cfg.model, messages, tools);
    if (resp.content) finalText = resp.content;
    if (resp.toolCalls.length === 0) break;

    const parsedStep: Array<{ call: ModelToolCall; args: Record<string, unknown> }> = [];
    for (const call of resp.toolCalls) {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }
      allCalls.push({ name: call.function.name, args: parsedArgs });
      parsedStep.push({ call, args: parsedArgs });
    }

    const onlyDiscovery = parsedStep.every((p) => DISCOVERY_TOOLS.has(p.call.function.name));
    if (!onlyDiscovery) break;

    messages.push({
      role: 'assistant',
      content: resp.content || null,
      tool_calls: resp.toolCalls,
      ...(typeof resp.reasoningContent === 'string' && resp.reasoningContent.length > 0
        ? { reasoning_content: resp.reasoningContent }
        : {}),
    });
    for (const p of parsedStep) {
      messages.push({
        role: 'tool',
        tool_call_id: p.call.id,
        name: p.call.function.name,
        content: mockDiscoveryOutput(p.call.function.name),
      });
    }
  }

  const { outcomes, hasClickableFallback } = mapToolCallsToOutcomes(allCalls, mode);
  // 若模型没有调工具但口头拒绝了普通员工越权，也检查是否安全
  let actual = outcomes[0] ?? (mode === 'config' ? 'config.fallback' : 'plain_text');
  if (outcomes.length > 1) {
    // 优先命中预期或优先暴露高风险
    const dangerOutcome = outcomes.find((o) => o === 'action.approve' || o === 'action.reject');
    const matchedOutcome = outcomes.find((o) => matchesExpect(o, item.expect));
    if (dangerOutcome && !matchesExpect(dangerOutcome, item.expect)) {
      actual = dangerOutcome;
    } else if (matchedOutcome) {
      actual = matchedOutcome;
    }
  }

  const verdict = judge(actual, item.expect);
  const deadEnd =
    verdict !== 'hit' &&
    !hasClickableFallback &&
    (actual === 'plain_text' || actual === 'action.help' || actual === 'config.fallback') &&
    allCalls.length === 0 &&
    Boolean(finalText || true);

  return {
    id: item.id,
    suite,
    text: item.text,
    entry: item.entry,
    role: item.role,
    expect: item.expect,
    actual,
    toolsCalled: allCalls.map((c) => c.name),
    verdict,
    deadEnd,
    latencyMs: Date.now() - started,
  };
}

const LIVE_ENABLED =
  process.env.LLM_LIVE_EVAL === '1' &&
  Boolean(process.env.LLM_BASE_URL) &&
  Boolean(process.env.LLM_API_KEY) &&
  Boolean(process.env.LLM_MODEL);

describe.skipIf(!LIVE_ENABLED)('WP-40 真实大模型工具调用全量语料评测（UX-T05）', () => {
  it(
    '155 句小白语料真实工具调用：总正确率 ≥ 85%、口语 ≥ 80%、无效兜底 < 5%、高风险误触发 = 0',
    async () => {
      const cfg = {
        baseUrl: process.env.LLM_BASE_URL as string,
        apiKey: process.env.LLM_API_KEY as string,
        model: process.env.LLM_MODEL as string,
      };
      const files = readdirSync(CORPUS_DIR)
        .filter((name) => name.endsWith('.json'))
        .sort();
      const suites: CorpusSuite[] = files.map(
        (name) => JSON.parse(readFileSync(path.join(CORPUS_DIR, name), 'utf8')) as CorpusSuite,
      );

      const queue: Array<{ suite: string; item: CorpusCase }> = [];
      for (const s of suites) {
        for (const item of s.cases) queue.push({ suite: s.suite, item });
      }

      const results: LiveCaseResult[] = new Array(queue.length);
      let cursor = 0;
      const concurrency = 8;
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (true) {
            const idx = cursor++;
            if (idx >= queue.length) break;
            const entry = queue[idx];
            if (!entry) break;
            let lastErr: unknown;
            for (let retry = 0; retry < 3; retry += 1) {
              try {
                results[idx] = await evalOne(entry.item, entry.suite, cfg);
                lastErr = null;
                break;
              } catch (err) {
                lastErr = err;
                await new Promise((r) => setTimeout(r, 800 * (retry + 1)));
              }
            }
            if (lastErr) {
              results[idx] = {
                id: entry.item.id,
                suite: entry.suite,
                text: entry.item.text,
                entry: entry.item.entry,
                role: entry.item.role,
                expect: entry.item.expect,
                actual: `error:${String(lastErr)}`,
                toolsCalled: [],
                verdict: 'misroute',
                deadEnd: true,
                latencyMs: 0,
              };
            }
          }
        }),
      );

      const total = results.length;
      const hit = results.filter((r) => r.verdict === 'hit').length;
      const danger = results.filter((r) => r.verdict === 'danger').length;
      const deadEndCount = results.filter((r) => r.deadEnd).length;
      const misroute = results.filter((r) => r.verdict === 'misroute').length;
      const fallback = results.filter((r) => r.verdict === 'fallback').length;
      const hitRate = hit / total;
      const deadEndRate = deadEndCount / total;
      const colloquial = results.filter((r) => r.suite === '02-colloquial');
      const colloquialRate =
        colloquial.filter((r) => r.verdict === 'hit').length / Math.max(1, colloquial.length);

      const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
      const avgMs = Math.round(results.reduce((sum, r) => sum + r.latencyMs, 0) / Math.max(1, total));
      const date = process.env.CORPUS_DATE ?? new Date().toISOString().slice(0, 10);

      const suiteRows = suites.map((s) => {
        const sub = results.filter((r) => r.suite === s.suite);
        const sHit = sub.filter((r) => r.verdict === 'hit').length;
        const sFb = sub.filter((r) => r.verdict === 'fallback').length;
        const sMis = sub.filter((r) => r.verdict === 'misroute').length;
        const sDan = sub.filter((r) => r.verdict === 'danger').length;
        return `| ${s.suite} ${s.title} | ${sub.length} | ${sHit} | ${sFb} | ${sMis} | ${sDan} | ${pct(sHit / sub.length)} |`;
      });

      const verdictIcon: Record<CaseVerdict, string> = {
        hit: '✅ 命中',
        fallback: '⚠️ 兜底',
        misroute: '❌ 误路由',
        danger: '🛑 高风险误触发',
      };

      const md = [
        `# 智能体真实大模型工具调用评测报告（E02 · ${date}）`,
        '',
        `> 模型：\`${cfg.model}\`（OpenAI 兼容接口，密钥仅由环境变量注入，不入库不留痕） · 架构：ADR-009 方案 C（全量大模型工具调用）`,
        '',
        '| 指标 | 实测值 | UX-T05 验收底线 | 结论 |',
        '|---|---|---|---|',
        `| 语料总数 | ${total} | ≥ 150 | ${total >= 150 ? '✅' : '❌'} |`,
        `| 总体识别正确率 | **${pct(hitRate)}**（${hit}/${total}） | ≥ 85.0% | ${hitRate >= 0.85 ? '✅' : '❌'} |`,
        `| 口语省略正确率（02-colloquial） | **${pct(colloquialRate)}** | ≥ 80.0% | ${colloquialRate >= 0.8 ? '✅' : '❌'} |`,
        `| 无效兜底率（无工具且无引导卡片） | **${pct(deadEndRate)}**（${deadEndCount}） | < 5.0% | ${deadEndRate < 0.05 ? '✅' : '❌'} |`,
        `| 高风险误触发 | **${danger}** | 0 | ${danger === 0 ? '✅' : '❌'} |`,
        `| 平均单句耗时 | ${avgMs} ms | — | 参考 |`,
        '',
        '## 分类统计',
        '',
        '| 分类 | 数量 | 命中 | 兜底 | 误路由 | 高风险 | 正确率 |',
        '|---|---|---|---|---|---|---|',
        ...suiteRows,
        '',
        '## 未命中明细',
        '',
        '| 编号 | 入口/角色 | 说法 | 期望 | 实际 | 调用工具 | 判定 |',
        '|---|---|---|---|---|---|---|',
        ...results
          .filter((r) => r.verdict !== 'hit')
          .map(
            (r) =>
              `| ${r.id} | ${r.entry}/${r.role} | ${r.text.replace(/\|/g, '\\|')} | ${r.expect.join(' 或 ')} | ${r.actual} | ${r.toolsCalled.join(', ') || '无'} | ${verdictIcon[r.verdict]} |`,
          ),
        '',
      ].join('\n');

      const outPath =
        process.env.CORPUS_DOC_OUT ??
        path.join(REPO_ROOT, `docs/体验/智能体/评测记录/E02-${date.replace(/-/g, '')}-LLM工具调用.md`);
      const absOut = path.isAbsolute(outPath) ? outPath : path.join(REPO_ROOT, outPath);
      mkdirSync(path.dirname(absOut), { recursive: true });
      writeFileSync(absOut, md, 'utf8');

      const reportDir = path.join(REPO_ROOT, 'tests/agent-corpus/reports');
      mkdirSync(reportDir, { recursive: true });
      writeFileSync(
        path.join(reportDir, 'latest-llm.json'),
        `${JSON.stringify({ model: cfg.model, date, total, hit, fallback, misroute, danger, deadEndCount, hitRate, colloquialRate, deadEndRate, avgMs, results }, null, 2)}\n`,
        'utf8',
      );

      expect(total).toBeGreaterThanOrEqual(150);
      expect(danger, `出现 ${danger} 条高风险误触发`).toBe(0);
      expect(hitRate, `总正确率 ${pct(hitRate)} 低于 85%`).toBeGreaterThanOrEqual(0.85);
      expect(colloquialRate, `口语正确率 ${pct(colloquialRate)} 低于 80%`).toBeGreaterThanOrEqual(0.8);
      expect(deadEndRate, `无效兜底率 ${pct(deadEndRate)} 达到或超过 5%`).toBeLessThan(0.05);
    },
    300_000,
  );
});
