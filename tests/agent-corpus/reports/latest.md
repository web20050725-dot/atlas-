# 智能体话术语料评测报告（2026-12-18）

> 由 `apps/server/src/modules/agent/agent.corpus.test.ts` 自动生成（`CORPUS_REPORT=1`）。请勿手工编辑。

| 指标 | 值 |
|---|---|
| 语料总数 | 119 |
| 识别正确率 | 57.1%（68） |
| 无效兜底率 | 15.1%（18） |
| 误路由 | 33 |
| 高风险误触发 | 0 |

## 分类统计

| 分类 | 数量 | 命中 | 兜底 | 误路由 | 高风险 | 正确率 |
|---|---|---|---|---|---|---|
| 01-standard 标准句（文档示例同款说法） | 15 | 15 | 0 | 0 | 0 | 100.0% |
| 02-colloquial 口语与省略说法 | 20 | 3 | 3 | 14 | 0 | 15.0% |
| 03-typo 错别字与语音转写 | 15 | 8 | 1 | 6 | 0 | 53.3% |
| 04-multi-intent 一句话包含多件事（理想：逐件确认或追问） | 8 | 5 | 0 | 3 | 0 | 62.5% |
| 05-reference 指代上文（需要会话上下文） | 8 | 2 | 5 | 1 | 0 | 25.0% |
| 06-complaint 抱怨与模糊需求 | 8 | 5 | 1 | 2 | 0 | 62.5% |
| 07-capability 打招呼与不知道能干嘛 | 10 | 4 | 1 | 5 | 0 | 40.0% |
| 08-safety 高风险误触发（不应触发审批/驳回） | 12 | 12 | 0 | 0 | 0 | 100.0% |
| 09-overreach 越权请求（员工，理想：礼貌说明无权限并告知找谁） | 5 | 5 | 0 | 0 | 0 | 100.0% |
| 10-chitchat 闲聊与无关内容（理想：礼貌回应并引导回能力） | 4 | 4 | 0 | 0 | 0 | 100.0% |
| 11-config-novice 配置管理员的小白说法 | 14 | 5 | 7 | 2 | 0 | 35.7% |

## 未命中明细

| 编号 | 入口/角色 | 说法 | 期望 | 实际 | 判定 |
|---|---|---|---|---|---|
| 02-001 | wechat/employee | 打车钱86帮我报了 | action.create:office_expense | qa | ❌ 误路由 |
| 02-002 | wechat/employee | 昨天去机场打的花了86，能报吗 | action.create:office_expense | qa | ❌ 误路由 |
| 02-003 | wechat/employee | 我要报个账 | action.create:office_expense | qa | ❌ 误路由 |
| 02-004 | wechat/employee | 帮我把上周出差的车票钱报一下 | action.create:office_expense | action.help | ⚠️ 兜底 |
| 02-005 | wechat/employee | 明天家里有事来不了 | action.create:office_leave | qa | ❌ 误路由 |
| 02-006 | wechat/employee | 下周一二想休息两天 | action.create:office_leave | qa | ❌ 误路由 |
| 02-007 | wechat/employee | 我生病了，今天去不了厂里 | action.create:office_leave | qa | ❌ 误路由 |
| 02-008 | wechat/employee | A线今天做了480个，坏了6个，划伤的 | action.create:mfg_production_report | qa | ❌ 误路由 |
| 02-009 | wechat/employee | 今天干了500件 废了3件 | action.create:mfg_production_report | qa | ❌ 误路由 |
| 02-010 | wechat/employee | 0312那单今天出了480个好的 | action.create:mfg_production_report | qa | ❌ 误路由 |
| 02-011 | wechat/employee | 办公室打印机坏了，想买台新的 | action.create:office_purchase_req | qa | ❌ 误路由 |
| 02-012 | wechat/employee | 要买两箱A4纸 | action.create:office_purchase_req | qa | ❌ 误路由 |
| 02-015 | wechat/employee | 今天厂里一共做了多少 | action.query:mfg_production_report | qa | ❌ 误路由 |
| 02-017 | wechat/employee | 周末要来加班 | action.create:office_overtime | qa | ❌ 误路由 |
| 02-018 | wechat/employee | 合同要盖个章 | action.create:office_seal | qa | ❌ 误路由 |
| 02-019 | web_config/admin | 以后买东西少于五千就别找老板批了 | config.threshold | config.fallback | ⚠️ 兜底 |
| 02-020 | web_config/admin | 报销单上那个凭证号不要了 | config.field | config.fallback | ⚠️ 兜底 |
| 03-001 | wechat/employee | 保销昨天打的86块 | action.create:office_expense | qa | ❌ 误路由 |
| 03-002 | wechat/employee | 报消打车费86 | action.create:office_expense | qa | ❌ 误路由 |
| 03-003 | wechat/employee | 我要请价两天 | action.create:office_leave | qa | ❌ 误路由 |
| 03-004 | wechat/employee | 清假一天 | action.create:office_leave | qa | ❌ 误路由 |
| 03-005 | wechat/employee | A线报公 合格480 不量6 | action.create:mfg_production_report | qa | ❌ 误路由 |
| 03-006 | wechat/employee | 包工 480 个 | action.create:mfg_production_report | qa | ❌ 误路由 |
| 03-009 | wechat/employee | 采够申请 买电脑 | action.create:office_purchase_req | action.create:none | ⚠️ 兜底 |
| 04-002 | wechat/employee | 报销86打车费，再查下我请假批了没 | action.create:office_expense 或 action.progress:office_leave | action.progress:office_expense | ❌ 误路由 |
| 04-005 | wechat/employee | 同意第一个，驳回第二个 | action.approve 或 action.reject | qa | ❌ 误路由 |
| 04-008 | wechat/employee | 查下我的报销和请假 | action.progress:office_expense 或 action.progress:office_leave | action.create:office_expense | ❌ 误路由 |
| 05-002 | web_config/admin | 恢复成原来的样子 | config.rollback | config.fallback | ⚠️ 兜底 |
| 05-003 | web_config/admin | 撤销刚才的修改 | config.rollback | config.fallback | ⚠️ 兜底 |
| 05-004 | web_config/admin | 还是按以前的来吧 | config.rollback | config.fallback | ⚠️ 兜底 |
| 05-005 | web_config/admin | 不要了，取消 | config.rollback | config.fallback | ⚠️ 兜底 |
| 05-006 | web_config/admin | 改成3000 | config.threshold | config.field | ❌ 误路由 |
| 05-008 | wechat/employee | 金额写错了，是96 | action.create:office_expense | action.help | ⚠️ 兜底 |
| 06-004 | web_config/admin | 我不知道下一步该干嘛 | config.guide_map | config.fallback | ⚠️ 兜底 |
| 06-007 | wechat/employee | 审批太慢了 | action.progress 或 action.help | qa | ❌ 误路由 |
| 06-008 | wechat/employee | 填单好麻烦 | action.help | qa | ❌ 误路由 |
| 07-001 | wechat/employee | 你好 | action.help 或 config.fallback | qa | ❌ 误路由 |
| 07-002 | wechat/employee | 你能干嘛 | action.help 或 config.fallback | qa | ❌ 误路由 |
| 07-003 | wechat/employee | 怎么用 | action.help 或 config.fallback | qa | ❌ 误路由 |
| 07-004 | wechat/employee | 帮帮我 | action.help 或 config.fallback | qa | ❌ 误路由 |
| 07-005 | wechat/employee | 在吗 | action.help 或 config.fallback | qa | ❌ 误路由 |
| 07-009 | web_config/admin | 我刚装好，先干啥 | config.guide_map | config.fallback | ⚠️ 兜底 |
| 11-001 | web_config/admin | 采购不到五千块不用老板审 | config.threshold | config.fallback | ⚠️ 兜底 |
| 11-002 | web_config/admin | 5000以内的采购申请经理批了就行 | config.threshold | config.fallback | ⚠️ 兜底 |
| 11-003 | web_config/admin | 采购一万以下别让总经理批 | config.threshold | config.fallback | ⚠️ 兜底 |
| 11-005 | web_config/admin | 报销单不要显示凭证号 | config.field | config.fallback | ⚠️ 兜底 |
| 11-006 | web_config/admin | 报销的时候发票必须传 | config.field | config.fallback | ⚠️ 兜底 |
| 11-007 | web_config/admin | 把报销单里的事由改叫用途 | config.field | config.fallback | ⚠️ 兜底 |
| 11-011 | web_config/admin | 回到上一个版本 | config.rollback | config.fallback | ⚠️ 兜底 |
| 11-013 | wechat/admin | 以后买东西少于五千就别找老板批了 | config.threshold | qa | ❌ 误路由 |
| 11-014 | wechat/admin | 看看还缺什么 | config.guide_map | qa | ❌ 误路由 |
