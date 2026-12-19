import { delay, http, HttpResponse } from 'msw';
import { mockMeta } from './data';
import type {
  AnnouncementItem,
  AnnouncementReceipts,
  CollabTask,
  DocDocumentItem,
  DocSpace,
  MissingReportStats,
  ProjectDetail,
  ProjectListItem,
  ProjectTimelineItem,
  ReportDetail,
  ReportListItem,
  ReportTemplate,
  ScheduleDetail,
  ScheduleOccurrence,
} from '@/features/collab/api';

function ok<T>(data: T, status = 200) {
  return HttpResponse.json({ data, meta: mockMeta }, { status });
}

const nowIso = () => new Date().toISOString();
const todayStr = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

/* ---------------- 公告 Mock ---------------- */

const mockAnnouncements: AnnouncementItem[] = [
  {
    id: 'ann-1',
    title: '2026 年 Q4 车间安全生产月与设备点检专项通知',
    content:
      '各位同事：\n\n为确保 Q4 生产旺季平稳运行，公司决定自本周一起开展为期 30 天的安全生产与设备点检专项行动。\n\n1. 各产线班长每日交接班前须在 Atlas 发起设备巡检确认；\n2. 发现异常隐患请在 30 分钟内通过「发起申请 - 异常上报」提交整改单；\n3. 行政与安全部将在每周五下午开展跨车间联合抽查。\n\n请所有部门成员阅读后点击「确认已读」。',
    pinned: true,
    status: 'published',
    targetAll: true,
    targetOrgIds: [],
    publishedBy: 'user-admin',
    publisherName: '系统管理员',
    publishedAt: '2026-12-18T09:00:00.000Z',
    isRead: false,
    readAt: null,
    recipientCount: 48,
    readCount: 39,
    unreadCount: 9,
    canManage: true,
  },
  {
    id: 'ann-2',
    title: '元旦假期值班排班及考勤打卡说明',
    content:
      '2027 年元旦放假时间为 1 月 1 日至 1 月 3 日，共 3 天。\n\n值班人员请提前在「考勤与假期」模块确认班次与打卡方式，调休额度将于节后自动发放至个人假期余额。',
    pinned: false,
    status: 'published',
    targetAll: true,
    targetOrgIds: [],
    publishedBy: 'user-admin',
    publisherName: '人力资源部',
    publishedAt: '2026-12-16T14:30:00.000Z',
    isRead: true,
    readAt: '2026-12-16T15:02:00.000Z',
    recipientCount: 48,
    readCount: 46,
    unreadCount: 2,
    canManage: true,
  },
  {
    id: 'ann-3',
    title: 'Atlas 协同与仓储新版本上线指南',
    content:
      '本次更新优化了轻量项目台账视图、公告阅读回执以及移动端快捷审批体验，欢迎各部门在日常办公中使用并反馈建议。',
    pinned: false,
    status: 'published',
    targetAll: false,
    targetOrgIds: ['org-prod', 'org-rd'],
    publishedBy: 'user-admin',
    publisherName: '信息化组',
    publishedAt: '2026-12-12T10:15:00.000Z',
    isRead: true,
    readAt: '2026-12-12T11:20:00.000Z',
    recipientCount: 26,
    readCount: 24,
    unreadCount: 2,
    canManage: true,
  },
];

/* ---------------- 汇报 Mock ---------------- */

const mockReportTemplates: ReportTemplate[] = [
  {
    code: 'daily',
    name: '工作日报',
    description: '记录当日核心产出、异常风险与次日计划',
    fields: [
      { code: 'done', label: '今日已完成事项', type: 'textarea', required: true, placeholder: '简述今日完成的重点任务与量化结果' },
      { code: 'plan', label: '明日工作计划', type: 'textarea', required: false, placeholder: '列出明日优先推进事项' },
      { code: 'risk', label: '需协调或阻塞事项', type: 'text', required: false, placeholder: '无则留空' },
    ],
  },
  {
    code: 'weekly',
    name: '工作周报',
    description: '总结本周阶段进展、数据指标与下周重点',
    fields: [
      { code: 'summary', label: '本周关键成果', type: 'textarea', required: true, placeholder: '按项目或目标分点说明' },
      { code: 'nextWeek', label: '下周工作重点', type: 'textarea', required: true, placeholder: '明确下周交付里程碑' },
    ],
  },
  {
    code: 'shift',
    name: '班次交接汇报',
    description: '产线交接班设备状态、产量与在制品交接说明',
    fields: [
      { code: 'output', label: '本班产量与良率', type: 'text', required: true, placeholder: '例如：完工 1,240 件，良率 99.2%' },
      { code: 'handover', label: '交接注意事项', type: 'textarea', required: true, placeholder: '设备运行、物料余量与待跟进事项' },
    ],
  },
];

const mockReports: ReportDetail[] = [
  {
    id: 'rep-1',
    templateCode: 'daily',
    templateName: '工作日报',
    title: '工作日报 · 一号产线工艺核验与物料齐套',
    content: '1. 完成一号产线新批次夹具调试，首件检验一次通过；\n2. 协同仓储确认下周主料安全库存，补提采购申请 1 单；\n3. 明日计划跟进二号产线预防性维护。',
    dataJson: { done: '完成夹具调试与首件检验', plan: '跟进二号产线维护' },
    reportDate: todayStr(),
    authorId: 'user-2',
    authorName: '周明',
    authorUsername: 'zhouming',
    orgUnitName: '制造一部',
    status: 'submitted',
    submittedAt: '2026-12-19T17:45:00.000Z',
    reviewerId: null,
    reviewerName: null,
    reviewedAt: null,
    reviewComment: null,
    commentCount: 1,
    comments: [
      {
        id: 'rep-c1',
        authorId: 'user-admin',
        authorName: '系统管理员',
        content: '夹具调试效率提升明显，二号线维护请提前通知设备组。',
        createdAt: '2026-12-19T18:05:00.000Z',
      },
    ],
  },
  {
    id: 'rep-2',
    templateCode: 'weekly',
    templateName: '工作周报',
    title: '工作周报 · Q4 交付进度与客户回款跟踪',
    content: '本周完成 3 个重点客户发货签收，累计回款 42.6 万元，逾期应收款项较上周下降 18%。',
    dataJson: { summary: '完成 3 个重点客户发货签收', nextWeek: '推进华东大客户续签谈判' },
    reportDate: '2026-12-18',
    authorId: 'user-admin',
    authorName: '系统管理员',
    authorUsername: 'admin',
    orgUnitName: '总部运营',
    status: 'reviewed',
    submittedAt: '2026-12-18T18:10:00.000Z',
    reviewerId: 'user-3',
    reviewerName: '林致远',
    reviewedAt: '2026-12-18T19:00:00.000Z',
    reviewComment: '回款节奏把控稳健，下周重点盯紧大客户合同续签。',
    commentCount: 0,
    comments: [],
  },
];

const mockLeaveUsers = new Set<string>(['user-leave-1']);

/* ---------------- 日程 Mock ---------------- */

const baseDay = new Date();
const makeIsoOffset = (dayOffset: number, hour: number, minute = 0) => {
  const d = new Date(baseDay.getFullYear(), baseDay.getMonth(), baseDay.getDate() + dayOffset, hour, minute, 0, 0);
  return d.toISOString();
};

const mockSchedules: ScheduleDetail[] = [
  {
    id: 'sch-1',
    title: '产线周例会与交付排期评审',
    description: '核对本周订单齐套率、瓶瓶颈工序产能以及下周发货节奏。',
    location: 'A 栋 302 会议室',
    startAt: makeIsoOffset(0, 10, 0),
    endAt: makeIsoOffset(0, 11, 30),
    allDay: false,
    organizerId: 'user-admin',
    organizerName: '系统管理员',
    recurrenceRule: 'FREQ=WEEKLY',
    reminderMinutes: 15,
    isOrganizer: true,
    participants: [
      { userId: 'user-admin', name: '系统管理员', username: 'admin' },
      { userId: 'user-2', name: '周明', username: 'zhouming' },
    ],
    completions: [],
  },
  {
    id: 'sch-2',
    title: '重点客户技术方案复盘',
    description: '梳理定制规格书修改项并确认报价单最终版本。',
    location: '线上会议室 #2',
    startAt: makeIsoOffset(1, 14, 0),
    endAt: makeIsoOffset(1, 15, 0),
    allDay: false,
    organizerId: 'user-admin',
    organizerName: '系统管理员',
    recurrenceRule: null,
    reminderMinutes: 60,
    isOrganizer: true,
    participants: [
      { userId: 'user-admin', name: '系统管理员', username: 'admin' },
    ],
    completions: [],
  },
  {
    id: 'sch-3',
    title: '月度库存盘点启动会',
    description: '确认原料仓与成品仓盘点分组及差异复核机制。',
    location: '物流中心一楼会议室',
    startAt: makeIsoOffset(-1, 9, 30),
    endAt: makeIsoOffset(-1, 10, 30),
    allDay: false,
    organizerId: 'user-admin',
    organizerName: '系统管理员',
    recurrenceRule: 'FREQ=MONTHLY',
    reminderMinutes: 15,
    isOrganizer: true,
    participants: [
      { userId: 'user-admin', name: '系统管理员', username: 'admin' },
    ],
    completions: [{ occurrenceStart: makeIsoOffset(-1, 9, 30), completedAt: makeIsoOffset(-1, 10, 40) }],
  },
];

/* ---------------- 轻量项目 Mock ---------------- */

const mockProjects: ProjectDetail[] = [
  {
    id: 'proj-1',
    code: 'PRJ-2026-MES',
    name: '一号车间数字化排产升级',
    description: '打通工单报工、质检首检与库存消耗联动，缩短交付周期 20%。',
    status: 'active',
    ownerId: 'user-admin',
    ownerName: '系统管理员',
    createdBy: 'user-admin',
    creatorName: '系统管理员',
    startDate: '2026-11-01',
    endDate: '2027-01-31',
    canManage: true,
    versions: [
      { id: 'ver-1', projectId: 'proj-1', name: 'v1.0 基础报工联调', startDate: '2026-11-01', endDate: '2026-12-10', status: 'done', sort: 1 },
      { id: 'ver-2', projectId: 'proj-1', name: 'v1.1 质检与看板上线', startDate: '2026-12-11', endDate: '2027-01-15', status: 'active', sort: 2 },
    ],
    tasks: [
      {
        id: 'ptask-1',
        projectId: 'proj-1',
        projectName: '一号车间数字化排产升级',
        versionId: 'ver-2',
        versionName: 'v1.1 质检与看板上线',
        title: '配置首件检验不良项下拉字典',
        description: '与质检部核对 12 类常见不良原因编码，并在移动端扫码报工页生效。',
        status: 'in_progress',
        priority: 'high',
        assigneeId: 'user-2',
        assigneeName: '周明',
        creatorId: 'user-admin',
        creatorName: '系统管理员',
        dueDate: '2026-12-24',
        sort: 1,
        createdAt: '2026-12-12T09:00:00.000Z',
        updatedAt: '2026-12-18T11:20:00.000Z',
        comments: [
          {
            id: 'tc-1',
            authorId: 'user-admin',
            authorName: '系统管理员',
            content: '质检部最新编码表已放进文档库「工艺标准」目录，可直接参照录入。',
            createdAt: '2026-12-17T10:15:00.000Z',
          },
        ],
      },
      {
        id: 'ptask-2',
        projectId: 'proj-1',
        projectName: '一号车间数字化排产升级',
        versionId: 'ver-2',
        versionName: 'v1.1 质检与看板上线',
        title: '验证工单完工自动扣减原料库存',
        description: '模拟 3 笔多规格工单完工入库，核对 BOM 倒冲数量与安全库存预警触发。',
        status: 'review',
        priority: 'urgent',
        assigneeId: 'user-admin',
        assigneeName: '系统管理员',
        creatorId: 'user-admin',
        creatorName: '系统管理员',
        dueDate: '2026-12-22',
        sort: 2,
        createdAt: '2026-12-14T14:00:00.000Z',
        updatedAt: '2026-12-19T08:30:00.000Z',
        comments: [],
      },
      {
        id: 'ptask-3',
        projectId: 'proj-1',
        projectName: '一号车间数字化排产升级',
        versionId: 'ver-2',
        versionName: 'v1.1 质检与看板上线',
        title: '整理车间班组长操作培训手册',
        description: '输出一页纸扫码报工操作指引并张贴至工位看板。',
        status: 'todo',
        priority: 'medium',
        assigneeId: 'user-3',
        assigneeName: '陈雪',
        creatorId: 'user-admin',
        creatorName: '系统管理员',
        dueDate: '2026-12-28',
        sort: 3,
        createdAt: '2026-12-15T10:00:00.000Z',
        updatedAt: '2026-12-15T10:00:00.000Z',
        comments: [],
      },
      {
        id: 'ptask-4',
        projectId: 'proj-1',
        projectName: '一号车间数字化排产升级',
        versionId: 'ver-1',
        versionName: 'v1.0 基础报工联调',
        title: '完成产线扫码枪终端入网测试',
        description: '覆盖 A/B 两条产线共 12 台无线扫码终端。',
        status: 'done',
        priority: 'high',
        assigneeId: 'user-2',
        assigneeName: '周明',
        creatorId: 'user-admin',
        creatorName: '系统管理员',
        dueDate: '2026-12-08',
        sort: 4,
        createdAt: '2026-11-28T09:00:00.000Z',
        updatedAt: '2026-12-07T16:40:00.000Z',
        comments: [],
      },
    ],
    statusCounts: { todo: 1, in_progress: 1, review: 1, done: 1 },
    progress: 25,
  },
  {
    id: 'proj-2',
    code: 'PRJ-2026-Q4C',
    name: '华东大客户年度续约与交付保障',
    description: '统筹华东区域前 10 核心客户合同续签、账期复核及定制品备货。',
    status: 'active',
    ownerId: 'user-3',
    ownerName: '陈雪',
    createdBy: 'user-admin',
    creatorName: '系统管理员',
    startDate: '2026-12-01',
    endDate: '2027-02-20',
    canManage: true,
    versions: [
      { id: 'ver-3', projectId: 'proj-2', name: '第一批重点客户签约', startDate: '2026-12-01', endDate: '2026-12-31', status: 'active', sort: 1 },
    ],
    tasks: [
      {
        id: 'ptask-5',
        projectId: 'proj-2',
        projectName: '华东大客户年度续约与交付保障',
        versionId: 'ver-3',
        versionName: '第一批重点客户签约',
        title: '确认华东精密机械 2027 框架协议条款',
        description: '法务与销售联合复核违约条款和阶梯返点方案。',
        status: 'in_progress',
        priority: 'high',
        assigneeId: 'user-3',
        assigneeName: '陈雪',
        creatorId: 'user-admin',
        creatorName: '系统管理员',
        dueDate: '2026-12-26',
        sort: 1,
        createdAt: '2026-12-10T09:30:00.000Z',
        updatedAt: '2026-12-18T15:00:00.000Z',
        comments: [],
      },
      {
        id: 'ptask-6',
        projectId: 'proj-2',
        projectName: '华东大客户年度续约与交付保障',
        versionId: 'ver-3',
        versionName: '第一批重点客户签约',
        title: '核对 2026 年度对账单与开票进度',
        description: '确保所有已签收发货单在 12 月 28 日前完成开票入账。',
        status: 'done',
        priority: 'medium',
        assigneeId: 'user-admin',
        assigneeName: '系统管理员',
        creatorId: 'user-admin',
        creatorName: '系统管理员',
        dueDate: '2026-12-18',
        sort: 2,
        createdAt: '2026-12-05T10:00:00.000Z',
        updatedAt: '2026-12-18T11:00:00.000Z',
        comments: [],
      },
    ],
    statusCounts: { todo: 0, in_progress: 1, review: 0, done: 1 },
    progress: 50,
  },
];

const mockProjectTimelines: Record<string, ProjectTimelineItem[]> = {
  'proj-1': [
    {
      id: 'tl-1',
      taskId: 'ptask-2',
      actorId: 'user-admin',
      actorName: '系统管理员',
      action: 'task.status_changed',
      detail: { title: '验证工单完工自动扣减原料库存', from: 'in_progress', to: 'review' },
      createdAt: '2026-12-19T08:30:00.000Z',
    },
    {
      id: 'tl-2',
      taskId: 'ptask-1',
      actorId: 'user-2',
      actorName: '周明',
      action: 'comment.created',
      detail: { title: '配置首件检验不良项下拉字典' },
      createdAt: '2026-12-17T10:15:00.000Z',
    },
    {
      id: 'tl-3',
      taskId: null,
      actorId: 'user-admin',
      actorName: '系统管理员',
      action: 'version.created',
      detail: { title: 'v1.1 质检与看板上线' },
      createdAt: '2026-12-11T09:00:00.000Z',
    },
  ],
  'proj-2': [
    {
      id: 'tl-4',
      taskId: 'ptask-6',
      actorId: 'user-admin',
      actorName: '系统管理员',
      action: 'task.status_changed',
      detail: { title: '核对 2026 年度对账单与开票进度', from: 'review', to: 'done' },
      createdAt: '2026-12-18T11:00:00.000Z',
    },
  ],
};

function recalcProject(project: ProjectDetail) {
  const counts: ProjectDetail['statusCounts'] = { todo: 0, in_progress: 0, review: 0, done: 0 };
  for (const task of project.tasks) {
    counts[task.status] = (counts[task.status] ?? 0) + 1;
  }
  project.statusCounts = counts;
  project.progress = project.tasks.length ? Math.round((counts.done / project.tasks.length) * 100) : 0;
}

function toProjectListItem(project: ProjectDetail): ProjectListItem {
  recalcProject(project);
  return {
    id: project.id,
    code: project.code,
    name: project.name,
    description: project.description,
    status: project.status,
    ownerId: project.ownerId,
    ownerName: project.ownerName,
    startDate: project.startDate,
    endDate: project.endDate,
    taskCount: project.tasks.length,
    doneCount: project.statusCounts.done,
    progress: project.progress,
    statusCounts: project.statusCounts,
    updatedAt: project.tasks[0]?.updatedAt ?? nowIso(),
  };
}

/* ---------------- 文档库 Mock ---------------- */

const mockDocSpaces: DocSpace[] = [
  {
    id: 'space-1',
    name: '生产与工艺标准',
    description: 'SOP 作业指导书、检验规范与设备保养手册',
    ownerId: 'user-admin',
    canManage: true,
    folders: [
      {
        id: 'folder-1',
        spaceId: 'space-1',
        parentId: null,
        name: '车间作业指导书 (SOP)',
        access: 'write',
        createdAt: '2026-10-01T09:00:00.000Z',
        permissions: [{ id: 'perm-1', subjectType: 'all', subjectId: null, access: 'read', includeSubOrg: false }],
      },
      {
        id: 'folder-2',
        spaceId: 'space-1',
        parentId: 'folder-1',
        name: '首件检验标准',
        access: 'write',
        createdAt: '2026-10-12T09:00:00.000Z',
        permissions: [{ id: 'perm-2', subjectType: 'all', subjectId: null, access: 'read', includeSubOrg: false }],
      },
    ],
  },
  {
    id: 'space-2',
    name: '企业制度与行政模板',
    description: '人事考勤制度、财务报销规范与常用合同范本',
    ownerId: 'user-admin',
    canManage: true,
    folders: [
      {
        id: 'folder-3',
        spaceId: 'space-2',
        parentId: null,
        name: '规章制度汇编',
        access: 'read',
        createdAt: '2026-09-15T09:00:00.000Z',
        permissions: [{ id: 'perm-3', subjectType: 'all', subjectId: null, access: 'read', includeSubOrg: false }],
      },
    ],
  },
];

const mockDocuments: DocDocumentItem[] = [
  {
    id: 'doc-1',
    spaceId: 'space-1',
    folderId: 'folder-1',
    folderName: '车间作业指导书 (SOP)',
    title: '一号产线数控加工标准作业指导书',
    filename: 'SOP-L01-CNC-2026.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 428_500,
    version: 3,
    uploadedBy: 'user-admin',
    uploaderName: '系统管理员',
    createdAt: '2026-11-10T09:00:00.000Z',
    updatedAt: '2026-12-16T14:20:00.000Z',
    access: 'write',
    canWrite: true,
  },
  {
    id: 'doc-2',
    spaceId: 'space-1',
    folderId: 'folder-1',
    folderName: '车间作业指导书 (SOP)',
    title: '2026 Q4 关键物料安全库存核定表',
    filename: 'safety-stock-q4.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sizeBytes: 86_400,
    version: 2,
    uploadedBy: 'user-2',
    uploaderName: '周明',
    createdAt: '2026-12-01T10:30:00.000Z',
    updatedAt: '2026-12-18T16:10:00.000Z',
    access: 'write',
    canWrite: true,
  },
  {
    id: 'doc-3',
    spaceId: 'space-1',
    folderId: 'folder-2',
    folderName: '首件检验标准',
    title: '外观与尺寸首检抽样判定细则',
    filename: 'qc-first-article-rules.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    sizeBytes: 152_000,
    version: 1,
    uploadedBy: 'user-admin',
    uploaderName: '系统管理员',
    createdAt: '2026-12-05T11:00:00.000Z',
    updatedAt: '2026-12-05T11:00:00.000Z',
    access: 'write',
    canWrite: true,
  },
  {
    id: 'doc-4',
    spaceId: 'space-2',
    folderId: 'folder-3',
    folderName: '规章制度汇编',
    title: '员工考勤与休假管理办法（2026 修订版）',
    filename: 'hr-attendance-policy-2026.pdf',
    mimeType: 'application/pdf',
    sizeBytes: 312_000,
    version: 2,
    uploadedBy: 'user-admin',
    uploaderName: '人力资源部',
    createdAt: '2026-09-20T09:00:00.000Z',
    updatedAt: '2026-11-30T17:00:00.000Z',
    access: 'read',
    canWrite: false,
  },
];

const mockDocVersions: Record<string, Array<{ id: string; version: number; changeNote: string; createdAt: string }>> = {
  'doc-1': [
    { id: 'dv-3', version: 3, changeNote: '补充新夹具零点校准与首检拍照要求', createdAt: '2026-12-16T14:20:00.000Z' },
    { id: 'dv-2', version: 2, changeNote: '更新刀具寿命更换阈值', createdAt: '2026-11-28T11:10:00.000Z' },
    { id: 'dv-1', version: 1, changeNote: '初始发布版本', createdAt: '2026-11-10T09:00:00.000Z' },
  ],
  'doc-2': [
    { id: 'dv-4', version: 2, changeNote: '调整主轴轴承与密封圈下限值', createdAt: '2026-12-18T16:10:00.000Z' },
    { id: 'dv-5', version: 1, changeNote: 'Q4 初版安全库存核定', createdAt: '2026-12-01T10:30:00.000Z' },
  ],
};

/* ---------------- 导出协同 Handlers ---------------- */

export const collabHandlers = [
  /* 公告 */
  http.get('/api/v1/collab/announcements', async () => {
    await delay(80);
    return ok({ items: mockAnnouncements, total: mockAnnouncements.length, page: 1, pageSize: 50 });
  }),

  http.post('/api/v1/collab/announcements', async ({ request }) => {
    await delay(100);
    const body = (await request.json()) as {
      title: string;
      content: string;
      pinned?: boolean;
      targetAll?: boolean;
      targetOrgIds?: string[];
    };
    const item: AnnouncementItem = {
      id: `ann-${Date.now().toString(36)}`,
      title: body.title,
      content: body.content,
      pinned: Boolean(body.pinned),
      status: 'published',
      targetAll: body.targetAll !== false,
      targetOrgIds: body.targetOrgIds ?? [],
      publishedBy: 'user-admin',
      publisherName: '系统管理员',
      publishedAt: nowIso(),
      isRead: true,
      readAt: nowIso(),
      recipientCount: body.targetAll === false ? Math.max(8, (body.targetOrgIds?.length ?? 1) * 12) : 48,
      readCount: 1,
      unreadCount: body.targetAll === false ? Math.max(7, (body.targetOrgIds?.length ?? 1) * 12 - 1) : 47,
      canManage: true,
    };
    mockAnnouncements.unshift(item);
    return ok(item, 201);
  }),

  http.get('/api/v1/collab/announcements/:id', async ({ params }) => {
    await delay(60);
    const found = mockAnnouncements.find((item) => item.id === params.id);
    return found ? ok(found) : HttpResponse.json({ error: { message: '公告不存在' } }, { status: 404 });
  }),

  http.post('/api/v1/collab/announcements/:id/read', async ({ params }) => {
    await delay(80);
    const found = mockAnnouncements.find((item) => item.id === params.id);
    if (!found) return HttpResponse.json({ error: { message: '公告不存在' } }, { status: 404 });
    const alreadyRead = found.isRead;
    if (!alreadyRead) {
      found.isRead = true;
      found.readAt = nowIso();
      found.readCount += 1;
      found.unreadCount = Math.max(0, found.unreadCount - 1);
    }
    return ok({ announcementId: found.id, readAt: found.readAt ?? nowIso(), alreadyRead });
  }),

  http.get('/api/v1/collab/announcements/:id/reads', async ({ params }) => {
    await delay(80);
    const found = mockAnnouncements.find((item) => item.id === params.id);
    const receipts: AnnouncementReceipts = {
      announcementId: String(params.id),
      title: found?.title ?? '公告',
      recipientCount: found?.recipientCount ?? 48,
      readCount: found?.readCount ?? 39,
      unreadCount: found?.unreadCount ?? 9,
      read: [
        { userId: 'user-2', name: '周明', username: 'zhouming', readAt: '2026-12-18T09:12:00.000Z' },
        { userId: 'user-3', name: '陈雪', username: 'chenxue', readAt: '2026-12-18T09:28:00.000Z' },
        { userId: 'user-4', name: '林致远', username: 'linzhiyuan', readAt: '2026-12-18T10:05:00.000Z' },
      ],
      unread: [
        { userId: 'user-5', name: '赵强', username: 'zhaoqiang' },
        { userId: 'user-6', name: '孙悦', username: 'sunyue' },
      ],
    };
    return ok(receipts);
  }),

  http.post('/api/v1/collab/announcements/:id/remind', async ({ params }) => {
    await delay(100);
    const found = mockAnnouncements.find((item) => item.id === params.id);
    return ok({ announcementId: String(params.id), reminded: found?.unreadCount ?? 2, notificationIds: ['n-1', 'n-2'] });
  }),

  /* 汇报 */
  http.get('/api/v1/collab/report-templates', async () => {
    await delay(60);
    return ok(mockReportTemplates);
  }),

  http.get('/api/v1/collab/reports', async ({ request }) => {
    await delay(80);
    const url = new URL(request.url);
    const scope = url.searchParams.get('scope') ?? 'mine';
    const items: ReportListItem[] = mockReports
      .filter((item) => (scope === 'mine' ? item.authorId === 'user-admin' || item.authorId === 'user-2' : true))
      .map((item) => ({
        id: item.id,
        templateCode: item.templateCode,
        templateName: item.templateName,
        title: item.title,
        contentPreview: item.content.slice(0, 80),
        reportDate: item.reportDate,
        authorId: item.authorId,
        authorName: item.authorName,
        authorUsername: item.authorUsername,
        orgUnitName: item.orgUnitName,
        status: item.status,
        submittedAt: item.submittedAt,
        reviewedAt: item.reviewedAt,
        reviewComment: item.reviewComment,
        commentCount: item.comments?.length ?? item.commentCount,
      }));
    return ok({ items, total: items.length, page: 1, pageSize: 50 });
  }),

  http.post('/api/v1/collab/reports', async ({ request }) => {
    await delay(100);
    const body = (await request.json()) as {
      templateCode: string;
      title: string;
      content: string;
      dataJson?: Record<string, unknown>;
      reportDate?: string;
    };
    const tpl = mockReportTemplates.find((t) => t.code === body.templateCode);
    const created: ReportDetail = {
      id: `rep-${Date.now().toString(36)}`,
      templateCode: body.templateCode,
      templateName: tpl?.name ?? '工作汇报',
      title: body.title,
      content: body.content,
      dataJson: body.dataJson ?? {},
      reportDate: body.reportDate ?? todayStr(),
      authorId: 'user-admin',
      authorName: '系统管理员',
      authorUsername: 'admin',
      orgUnitName: '总部运营',
      status: 'submitted',
      submittedAt: nowIso(),
      reviewerId: null,
      reviewerName: null,
      reviewedAt: null,
      reviewComment: null,
      commentCount: 0,
      comments: [],
    };
    mockReports.unshift(created);
    return ok(created, 201);
  }),

  http.get('/api/v1/collab/reports/missing', async ({ request }) => {
    await delay(80);
    const url = new URL(request.url);
    const date = url.searchParams.get('date') ?? todayStr();
    const candidates = [
      { userId: 'user-5', name: '赵强', username: 'zhaoqiang', orgUnitName: '制造一部' },
      { userId: 'user-6', name: '孙悦', username: 'sunyue', orgUnitName: '品保部' },
      { userId: 'user-leave-1', name: '王磊', username: 'wanglei', orgUnitName: '仓储物流部' },
    ];
    const missing = candidates.filter((c) => !mockLeaveUsers.has(c.userId));
    const excludedLeave = candidates.filter((c) => mockLeaveUsers.has(c.userId));
    const stats: MissingReportStats = {
      date,
      reportDate: date,
      templateCode: 'daily',
      expectedCount: 16 - excludedLeave.length,
      submittedCount: 16 - excludedLeave.length - missing.length,
      leaveCount: excludedLeave.length,
      missingCount: missing.length,
      missing,
      submitted: [
        { userId: 'user-2', name: '周明', username: 'zhouming', orgUnitName: '制造一部' },
      ],
      excludedLeave,
    };
    return ok(stats);
  }),

  http.post('/api/v1/collab/reports/leave-days', async ({ request }) => {
    await delay(80);
    const body = (await request.json()) as { userId: string; dates: string[] };
    mockLeaveUsers.add(body.userId);
    return ok({ userId: body.userId, dates: body.dates, inserted: body.dates.length });
  }),

  http.get('/api/v1/collab/reports/:id', async ({ params }) => {
    await delay(60);
    const found = mockReports.find((item) => item.id === params.id);
    return found ? ok(found) : HttpResponse.json({ error: { message: '汇报不存在' } }, { status: 404 });
  }),

  http.post('/api/v1/collab/reports/:id/review', async ({ params, request }) => {
    await delay(80);
    const found = mockReports.find((item) => item.id === params.id);
    if (!found) return HttpResponse.json({ error: { message: '汇报不存在' } }, { status: 404 });
    const body = (await request.json()) as { comment?: string };
    found.status = 'reviewed';
    found.reviewerId = 'user-admin';
    found.reviewerName = '系统管理员';
    found.reviewedAt = nowIso();
    found.reviewComment = body.comment || '已阅';
    return ok(found);
  }),

  http.post('/api/v1/collab/reports/:id/comments', async ({ params, request }) => {
    await delay(80);
    const found = mockReports.find((item) => item.id === params.id);
    if (!found) return HttpResponse.json({ error: { message: '汇报不存在' } }, { status: 404 });
    const body = (await request.json()) as { content: string };
    const comment = {
      id: `rc-${Date.now().toString(36)}`,
      authorId: 'user-admin',
      authorName: '系统管理员',
      content: body.content,
      createdAt: nowIso(),
    };
    found.comments = [...(found.comments ?? []), comment];
    found.commentCount = found.comments.length;
    return ok(comment, 201);
  }),

  /* 日程 */
  http.get('/api/v1/collab/schedules', async ({ request }) => {
    await delay(80);
    const url = new URL(request.url);
    const from = url.searchParams.get('from') ?? makeIsoOffset(-15, 0, 0);
    const to = url.searchParams.get('to') ?? makeIsoOffset(15, 23, 59);
    const items: ScheduleOccurrence[] = mockSchedules.map((sch) => {
      const completion = sch.completions.find((c) => c.occurrenceStart === sch.startAt);
      return {
        scheduleId: sch.id,
        occurrenceStart: sch.startAt,
        occurrenceEnd: sch.endAt,
        title: sch.title,
        description: sch.description,
        location: sch.location,
        allDay: sch.allDay,
        organizerId: sch.organizerId,
        organizerName: sch.organizerName,
        recurrenceRule: sch.recurrenceRule,
        reminderMinutes: sch.reminderMinutes,
        isOrganizer: sch.isOrganizer,
        completed: Boolean(completion),
        completedAt: completion?.completedAt ?? null,
        participants: sch.participants,
      };
    });
    return ok({ from, to, items });
  }),

  http.post('/api/v1/collab/schedules', async ({ request }) => {
    await delay(100);
    const body = (await request.json()) as {
      title: string;
      description?: string;
      location?: string | null;
      startAt: string;
      endAt: string;
      allDay?: boolean;
      recurrenceRule?: string | null;
      reminderMinutes?: number | null;
    };
    const created: ScheduleDetail = {
      id: `sch-${Date.now().toString(36)}`,
      title: body.title,
      description: body.description ?? '',
      location: body.location ?? null,
      startAt: body.startAt,
      endAt: body.endAt,
      allDay: Boolean(body.allDay),
      organizerId: 'user-admin',
      organizerName: '系统管理员',
      recurrenceRule: body.recurrenceRule ?? null,
      reminderMinutes: body.reminderMinutes ?? null,
      isOrganizer: true,
      participants: [{ userId: 'user-admin', name: '系统管理员', username: 'admin' }],
      completions: [],
    };
    mockSchedules.unshift(created);
    return ok(created, 201);
  }),

  http.get('/api/v1/collab/schedules/:id', async ({ params }) => {
    await delay(60);
    const found = mockSchedules.find((item) => item.id === params.id);
    return found ? ok(found) : HttpResponse.json({ error: { message: '日程不存在' } }, { status: 404 });
  }),

  http.post('/api/v1/collab/schedules/:id/complete', async ({ params, request }) => {
    await delay(80);
    const found = mockSchedules.find((item) => item.id === params.id);
    if (!found) return HttpResponse.json({ error: { message: '日程不存在' } }, { status: 404 });
    const body = (await request.json()) as { occurrenceStart: string };
    const existing = found.completions.find((c) => c.occurrenceStart === body.occurrenceStart);
    if (existing) {
      return ok({ scheduleId: found.id, occurrenceStart: body.occurrenceStart, completedAt: existing.completedAt, alreadyCompleted: true });
    }
    const completedAt = nowIso();
    found.completions.push({ occurrenceStart: body.occurrenceStart, completedAt });
    return ok({ scheduleId: found.id, occurrenceStart: body.occurrenceStart, completedAt, alreadyCompleted: false });
  }),

  /* 轻量项目 */
  http.get('/api/v1/collab/projects', async () => {
    await delay(80);
    return ok({ items: mockProjects.map(toProjectListItem) });
  }),

  http.post('/api/v1/collab/projects', async ({ request }) => {
    await delay(100);
    const body = (await request.json()) as {
      code: string;
      name: string;
      description?: string;
      ownerId?: string;
      startDate?: string;
      endDate?: string;
    };
    const created: ProjectDetail = {
      id: `proj-${Date.now().toString(36)}`,
      code: body.code,
      name: body.name,
      description: body.description ?? '',
      status: 'active',
      ownerId: body.ownerId ?? 'user-admin',
      ownerName: '系统管理员',
      createdBy: 'user-admin',
      creatorName: '系统管理员',
      startDate: body.startDate ?? null,
      endDate: body.endDate ?? null,
      canManage: true,
      versions: [],
      tasks: [],
      statusCounts: { todo: 0, in_progress: 0, review: 0, done: 0 },
      progress: 0,
    };
    mockProjects.unshift(created);
    mockProjectTimelines[created.id] = [
      {
        id: `tl-${Date.now().toString(36)}`,
        taskId: null,
        actorId: 'user-admin',
        actorName: '系统管理员',
        action: 'project.created',
        detail: { title: created.name },
        createdAt: nowIso(),
      },
    ];
    return ok(created, 201);
  }),

  http.get('/api/v1/collab/projects/:id', async ({ params }) => {
    await delay(60);
    const found = mockProjects.find((p) => p.id === params.id);
    if (!found) return HttpResponse.json({ error: { message: '项目不存在' } }, { status: 404 });
    recalcProject(found);
    return ok(found);
  }),

  http.post('/api/v1/collab/projects/:id/versions', async ({ params, request }) => {
    await delay(80);
    const found = mockProjects.find((p) => p.id === params.id);
    if (!found) return HttpResponse.json({ error: { message: '项目不存在' } }, { status: 404 });
    const body = (await request.json()) as { name: string; startDate?: string; endDate?: string; status?: 'active' | 'done' };
    const version = {
      id: `ver-${Date.now().toString(36)}`,
      projectId: found.id,
      name: body.name,
      startDate: body.startDate ?? null,
      endDate: body.endDate ?? null,
      status: body.status ?? ('active' as const),
      sort: found.versions.length + 1,
    };
    found.versions.push(version);
    mockProjectTimelines[found.id] = [
      {
        id: `tl-${Date.now().toString(36)}`,
        taskId: null,
        actorId: 'user-admin',
        actorName: '系统管理员',
        action: 'version.created',
        detail: { title: version.name },
        createdAt: nowIso(),
      },
      ...(mockProjectTimelines[found.id] ?? []),
    ];
    return ok(version, 201);
  }),

  http.post('/api/v1/collab/projects/:id/tasks', async ({ params, request }) => {
    await delay(80);
    const found = mockProjects.find((p) => p.id === params.id);
    if (!found) return HttpResponse.json({ error: { message: '项目不存在' } }, { status: 404 });
    const body = (await request.json()) as {
      title: string;
      description?: string;
      versionId?: string | null;
      assigneeId?: string | null;
      priority?: CollabTask['priority'];
      status?: CollabTask['status'];
      dueDate?: string | null;
    };
    const version = found.versions.find((v) => v.id === body.versionId);
    const task: CollabTask = {
      id: `ptask-${Date.now().toString(36)}`,
      projectId: found.id,
      projectName: found.name,
      versionId: body.versionId ?? null,
      versionName: version?.name ?? null,
      title: body.title,
      description: body.description ?? '',
      status: body.status ?? 'todo',
      priority: body.priority ?? 'medium',
      assigneeId: body.assigneeId ?? null,
      assigneeName: body.assigneeId ? '周明' : null,
      creatorId: 'user-admin',
      creatorName: '系统管理员',
      dueDate: body.dueDate ?? null,
      sort: found.tasks.length + 1,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      comments: [],
    };
    found.tasks.unshift(task);
    recalcProject(found);
    mockProjectTimelines[found.id] = [
      {
        id: `tl-${Date.now().toString(36)}`,
        taskId: task.id,
        actorId: 'user-admin',
        actorName: '系统管理员',
        action: 'task.created',
        detail: { title: task.title },
        createdAt: nowIso(),
      },
      ...(mockProjectTimelines[found.id] ?? []),
    ];
    return ok(task, 201);
  }),

  http.get('/api/v1/collab/projects/:id/timeline', async ({ params }) => {
    await delay(60);
    return ok({ items: mockProjectTimelines[String(params.id)] ?? [] });
  }),

  http.get('/api/v1/collab/tasks/:id', async ({ params }) => {
    await delay(60);
    for (const proj of mockProjects) {
      const task = proj.tasks.find((t) => t.id === params.id);
      if (task) return ok(task);
    }
    return HttpResponse.json({ error: { message: '任务不存在' } }, { status: 404 });
  }),

  http.patch('/api/v1/collab/tasks/:id', async ({ params, request }) => {
    await delay(80);
    const body = (await request.json()) as Partial<CollabTask>;
    for (const proj of mockProjects) {
      const task = proj.tasks.find((t) => t.id === params.id);
      if (task) {
        const prevStatus = task.status;
        Object.assign(task, body, { updatedAt: nowIso() });
        recalcProject(proj);
        if (body.status && body.status !== prevStatus) {
          mockProjectTimelines[proj.id] = [
            {
              id: `tl-${Date.now().toString(36)}`,
              taskId: task.id,
              actorId: 'user-admin',
              actorName: '系统管理员',
              action: 'task.status_changed',
              detail: { title: task.title, from: prevStatus, to: body.status },
              createdAt: nowIso(),
            },
            ...(mockProjectTimelines[proj.id] ?? []),
          ];
        }
        return ok(task);
      }
    }
    return HttpResponse.json({ error: { message: '任务不存在' } }, { status: 404 });
  }),

  http.post('/api/v1/collab/tasks/:id/comments', async ({ params, request }) => {
    await delay(80);
    const body = (await request.json()) as { content: string };
    for (const proj of mockProjects) {
      const task = proj.tasks.find((t) => t.id === params.id);
      if (task) {
        const comment = {
          id: `tc-${Date.now().toString(36)}`,
          authorId: 'user-admin',
          authorName: '系统管理员',
          content: body.content,
          createdAt: nowIso(),
        };
        task.comments = [...(task.comments ?? []), comment];
        return ok(comment, 201);
      }
    }
    return HttpResponse.json({ error: { message: '任务不存在' } }, { status: 404 });
  }),

  /* 文档库 */
  http.get('/api/v1/collab/docs/tree', async () => {
    await delay(60);
    return ok({ spaces: mockDocSpaces });
  }),

  http.post('/api/v1/collab/docs/spaces', async ({ request }) => {
    await delay(80);
    const body = (await request.json()) as { name: string; description?: string };
    const created: DocSpace = {
      id: `space-${Date.now().toString(36)}`,
      name: body.name,
      description: body.description ?? '',
      ownerId: 'user-admin',
      canManage: true,
      folders: [],
    };
    mockDocSpaces.push(created);
    return ok(created, 201);
  }),

  http.post('/api/v1/collab/docs/folders', async ({ request }) => {
    await delay(80);
    const body = (await request.json()) as { spaceId: string; parentId?: string | null; name: string };
    const space = mockDocSpaces.find((s) => s.id === body.spaceId);
    if (!space) return HttpResponse.json({ error: { message: '文档空间不存在' } }, { status: 404 });
    const folder = {
      id: `folder-${Date.now().toString(36)}`,
      spaceId: space.id,
      parentId: body.parentId ?? null,
      name: body.name,
      access: 'write' as const,
      createdAt: nowIso(),
      permissions: [],
    };
    space.folders.push(folder);
    return ok(folder, 201);
  }),

  http.put('/api/v1/collab/docs/folders/:id/permissions', async ({ params, request }) => {
    await delay(80);
    const body = (await request.json()) as { permissions: DocSpace['folders'][number]['permissions'] };
    for (const space of mockDocSpaces) {
      const folder = space.folders.find((f) => f.id === params.id);
      if (folder) {
        folder.permissions = body.permissions ?? [];
        return ok({ folderId: folder.id, permissions: folder.permissions });
      }
    }
    return HttpResponse.json({ error: { message: '目录不存在' } }, { status: 404 });
  }),

  http.get('/api/v1/collab/docs/documents', async ({ request }) => {
    await delay(80);
    const url = new URL(request.url);
    const folderId = url.searchParams.get('folderId');
    const items = folderId ? mockDocuments.filter((d) => d.folderId === folderId) : mockDocuments;
    return ok({ items });
  }),

  http.post('/api/v1/files/upload', async () => {
    await delay(100);
    return ok({
      fileId: `file-${Date.now().toString(36)}`,
      url: '/api/v1/files/mock',
      filename: 'uploaded-doc.txt',
      size: 1024,
      mimeType: 'text/plain',
      sha256: 'mock-sha256',
    });
  }),

  http.post('/api/v1/collab/docs/documents', async ({ request }) => {
    await delay(80);
    const body = (await request.json()) as { folderId: string; title: string; fileId: string };
    const created: DocDocumentItem = {
      id: `doc-${Date.now().toString(36)}`,
      spaceId: 'space-1',
      folderId: body.folderId,
      folderName: '文档目录',
      title: body.title,
      filename: `${body.title}.pdf`,
      mimeType: 'application/pdf',
      sizeBytes: 128_000,
      version: 1,
      uploadedBy: 'user-admin',
      uploaderName: '系统管理员',
      createdAt: nowIso(),
      updatedAt: nowIso(),
      access: 'write',
      canWrite: true,
    };
    mockDocuments.unshift(created);
    return ok(created, 201);
  }),

  http.get('/api/v1/collab/docs/documents/:id/preview', async ({ params }) => {
    await delay(60);
    const doc = mockDocuments.find((d) => d.id === params.id) ?? mockDocuments[0];
    if (!doc) return HttpResponse.json({ error: { message: '文档不存在' } }, { status: 404 });
    return ok({
      document: {
        id: doc.id,
        title: doc.title,
        filename: doc.filename,
        mimeType: doc.mimeType,
        version: doc.version,
        sizeBytes: doc.sizeBytes,
      },
      preview: doc.filename.endsWith('.xlsx')
        ? {
            kind: 'xlsx' as const,
            truncated: false,
            sheets: [
              {
                name: '安全库存核定',
                rows: [
                  ['物料编码', '物料名称', '当前结存', '安全下限', '安全上限'],
                  ['MAT-1001', '主轴精密轴承 6205', '128', '80', '300'],
                  ['MAT-1008', '耐油氟胶密封圈 Φ32', '42', '60', '200'],
                ],
              },
            ],
          }
        : {
            kind: 'text' as const,
            truncated: false,
            text: `《${doc.title}》\n\n版本：v${doc.version}\n文件名：${doc.filename}\n\n一、适用范围\n本规范适用于公司制造中心与品保部相关岗位日常作业。\n\n二、核心执行要点\n1. 开机前核对工单号与工艺版本；\n2. 首件必须由班组长与质检员双签确认；\n3. 异常停机超过 15 分钟须立即上报。\n`,
          },
      contentUrl: `/api/v1/collab/docs/documents/${doc.id}/content`,
    });
  }),

  http.get('/api/v1/collab/docs/documents/:id/versions', async ({ params }) => {
    await delay(60);
    return ok({ items: mockDocVersions[String(params.id)] ?? [] });
  }),

  http.post('/api/v1/collab/docs/documents/:id/versions', async ({ params, request }) => {
    await delay(80);
    const doc = mockDocuments.find((d) => d.id === params.id);
    if (!doc) return HttpResponse.json({ error: { message: '文档不存在' } }, { status: 404 });
    const body = (await request.json()) as { changeNote?: string };
    doc.version += 1;
    doc.updatedAt = nowIso();
    mockDocVersions[doc.id] = [
      { id: `dv-${Date.now().toString(36)}`, version: doc.version, changeNote: body.changeNote || '常规更新', createdAt: nowIso() },
      ...(mockDocVersions[doc.id] ?? []),
    ];
    return ok(doc, 201);
  }),

  http.post('/api/v1/collab/docs/documents/:id/shares', async ({ params }) => {
    await delay(80);
    const token = `demo-share-${String(params.id)}`;
    return ok({
      id: `share-${Date.now().toString(36)}`,
      documentId: String(params.id),
      token,
      shareUrl: `/public/doc-share/${token}`,
      expiresAt: makeIsoOffset(7, 23, 59),
    });
  }),

  http.get('/api/v1/public/doc-shares/:token', async () => {
    await delay(80);
    const doc = mockDocuments[0];
    if (!doc) return HttpResponse.json({ error: { message: '分享链接不存在' } }, { status: 404 });
    return ok({
      document: {
        title: doc.title,
        filename: doc.filename,
        mimeType: doc.mimeType,
        version: doc.version,
        sizeBytes: doc.sizeBytes,
      },
      preview: {
        kind: 'text' as const,
        truncated: false,
        text: `《${doc.title}》外部分享只读预览\n\n本链接仅供受邀方查阅，请勿外传。`,
      },
      contentUrl: `/api/v1/collab/docs/documents/${doc.id}/content`,
    });
  }),
];
