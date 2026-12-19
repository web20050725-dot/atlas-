import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight,
  Clock3,
  GitBranch,
  LayoutGrid,
  List,
  MessageSquare,
  Plus,
  Send,
  Users,
} from 'lucide-react';
import {
  Button,
  DataTable,
  EmptyState,
  FilterBar,
  FormDrawer,
  FormField,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusTag,
  Textarea,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
  type StatusTone,
} from '@atlas/ui-web';
import { Card, CardContent } from '@/components/ui/card';
import { collabApi, type CollabTask, type ProjectListItem } from '@/features/collab/api';
import { orgApi } from '@/features/org/api';
import { queryKeys } from '@/lib/query';

const COLUMNS: Array<{ status: CollabTask['status']; label: string; tone: StatusTone }> = [
  { status: 'todo', label: '待处理', tone: 'neutral' },
  { status: 'in_progress', label: '进行中', tone: 'info' },
  { status: 'review', label: '待评审', tone: 'warning' },
  { status: 'done', label: '已完成', tone: 'success' },
];

const TASK_STATUS_MAP: Record<string, { label: string; tone: StatusTone }> = {
  todo: { label: '待处理', tone: 'neutral' },
  in_progress: { label: '进行中', tone: 'info' },
  review: { label: '待评审', tone: 'warning' },
  done: { label: '已完成', tone: 'success' },
};

const PRIORITY_MAP: Record<string, { label: string; tone: StatusTone }> = {
  low: { label: '低', tone: 'neutral' },
  medium: { label: '中', tone: 'info' },
  high: { label: '高', tone: 'warning' },
  urgent: { label: '紧急', tone: 'danger' },
};

const ACTIVITY_LABEL: Record<string, string> = {
  'project.created': '创建了项目',
  'project.updated': '更新了项目',
  'version.created': '创建了版本',
  'task.created': '创建了任务',
  'task.updated': '更新了任务',
  'task.status_changed': '调整了任务状态',
  'comment.created': '发表了评论',
};

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function formatDateRange(start: string | null, end: string | null): string {
  if (!start && !end) return '—';
  return `${start ?? '未设'} ~ ${end ?? '未设'}`;
}

function translateStatus(code: unknown): string {
  const key = String(code ?? '');
  return TASK_STATUS_MAP[key]?.label ?? key;
}

function suggestProjectCode(): string {
  const now = new Date();
  const y = now.getFullYear();
  const suffix = String(now.getTime()).slice(-3);
  return `PRJ-${y}-${suffix}`;
}

export default function ProjectsPage() {
  const queryClient = useQueryClient();

  /* 一级台账筛选与新建项目弹窗 */
  const [projectFilters, setProjectFilters] = useState<FilterValues>({
    keyword: '',
    status: '',
    ownerId: '',
  });
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [projectForm, setProjectForm] = useState({
    code: '',
    name: '',
    description: '',
    ownerId: '',
    startDate: '',
    endDate: '',
  });

  /* 二级项目工作区状态 */
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [workspaceView, setWorkspaceView] = useState<'table' | 'board'>('table');
  const [taskFilters, setTaskFilters] = useState<FilterValues>({
    keyword: '',
    versionId: '',
    priority: '',
  });
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);

  /* 二级抽屉状态 */
  const [taskCreateOpen, setTaskCreateOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const [versionForm, setVersionForm] = useState({ name: '', startDate: '', endDate: '' });
  const [taskForm, setTaskForm] = useState({
    title: '',
    description: '',
    versionId: '',
    assigneeId: '',
    priority: 'medium',
    dueDate: '',
  });
  const [commentText, setCommentText] = useState('');

  const projectsQuery = useQuery({ queryKey: queryKeys.collab.projects, queryFn: collabApi.projects });
  const peopleQuery = useQuery({ queryKey: queryKeys.org.people({ status: 'active' }), queryFn: () => orgApi.people() });

  const detailQuery = useQuery({
    queryKey: queryKeys.collab.project(activeProjectId ?? ''),
    queryFn: () => collabApi.projectDetail(activeProjectId ?? ''),
    enabled: Boolean(activeProjectId),
  });
  const timelineQuery = useQuery({
    queryKey: queryKeys.collab.timeline(activeProjectId ?? ''),
    queryFn: () => collabApi.projectTimeline(activeProjectId ?? ''),
    enabled: Boolean(activeProjectId) && timelineOpen,
  });
  const taskDetailQuery = useQuery({
    queryKey: queryKeys.collab.task(selectedTaskId ?? ''),
    queryFn: () => collabApi.taskDetail(selectedTaskId ?? ''),
    enabled: Boolean(selectedTaskId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.collab.all });
  };

  const createProjectMutation = useMutation({
    mutationFn: () =>
      collabApi.createProject({
        code: projectForm.code.trim() || suggestProjectCode(),
        name: projectForm.name.trim(),
        description: projectForm.description.trim() || undefined,
        ownerId: projectForm.ownerId || undefined,
        startDate: projectForm.startDate || undefined,
        endDate: projectForm.endDate || undefined,
      }),
    onSuccess: (project) => {
      toast.success('项目已创建');
      setCreateModalOpen(false);
      setProjectForm({ code: '', name: '', description: '', ownerId: '', startDate: '', endDate: '' });
      setActiveProjectId(project.id);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const createVersionMutation = useMutation({
    mutationFn: () =>
      collabApi.createProjectVersion(activeProjectId ?? '', {
        name: versionForm.name.trim(),
        startDate: versionForm.startDate || undefined,
        endDate: versionForm.endDate || undefined,
      }),
    onSuccess: () => {
      toast.success('版本已创建');
      setVersionForm({ name: '', startDate: '', endDate: '' });
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const createTaskMutation = useMutation({
    mutationFn: () =>
      collabApi.createTask(activeProjectId ?? '', {
        title: taskForm.title.trim(),
        description: taskForm.description.trim() || undefined,
        versionId: taskForm.versionId || null,
        assigneeId: taskForm.assigneeId || null,
        priority: taskForm.priority,
        dueDate: taskForm.dueDate || null,
      }),
    onSuccess: () => {
      toast.success('任务已创建');
      setTaskCreateOpen(false);
      setTaskForm({ title: '', description: '', versionId: '', assigneeId: '', priority: 'medium', dueDate: '' });
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const updateTaskMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) =>
      collabApi.updateTask(id, payload),
    onSuccess: () => {
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const commentMutation = useMutation({
    mutationFn: () => collabApi.addTaskComment(selectedTaskId ?? '', commentText.trim()),
    onSuccess: () => {
      toast.success('评论已发表');
      setCommentText('');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const projectFilterFields: FilterField[] = useMemo(
    () => [
      { key: 'keyword', label: '关键词', placeholder: '搜索项目名称或编码…' },
      {
        key: 'status',
        label: '状态',
        type: 'select',
        options: [
          { value: 'active', label: '进行中' },
          { value: 'archived', label: '已归档' },
        ],
      },
      {
        key: 'ownerId',
        label: '负责人',
        type: 'select',
        options: (peopleQuery.data ?? []).map((p) => ({ value: p.id, label: p.name })),
      },
    ],
    [peopleQuery.data],
  );

  const taskFilterFields: FilterField[] = useMemo(
    () => [
      { key: 'keyword', label: '关键词', placeholder: '搜索任务标题或负责人…' },
      {
        key: 'versionId',
        label: '所属版本',
        type: 'select',
        options: (detailQuery.data?.versions ?? []).map((v) => ({ value: v.id, label: v.name })),
      },
      {
        key: 'priority',
        label: '优先级',
        type: 'select',
        options: Object.entries(PRIORITY_MAP).map(([value, meta]) => ({
          value,
          label: `${meta.label}优先级`,
        })),
      },
    ],
    [detailQuery.data?.versions],
  );

  const filteredProjects = useMemo(() => {
    const kw = (projectFilters.keyword ?? '').trim().toLowerCase();
    return (projectsQuery.data?.items ?? []).filter((item) => {
      if (projectFilters.status && item.status !== projectFilters.status) return false;
      if (projectFilters.ownerId && item.ownerId !== projectFilters.ownerId) return false;
      if (kw && !item.name.toLowerCase().includes(kw) && !item.code.toLowerCase().includes(kw)) {
        return false;
      }
      return true;
    });
  }, [projectsQuery.data, projectFilters]);

  const filteredTasks = useMemo(() => {
    const kw = (taskFilters.keyword ?? '').trim().toLowerCase();
    return (detailQuery.data?.tasks ?? []).filter((task) => {
      if (taskFilters.versionId && task.versionId !== taskFilters.versionId) return false;
      if (taskFilters.priority && task.priority !== taskFilters.priority) return false;
      if (kw && !task.title.toLowerCase().includes(kw) && !(task.assigneeName ?? '').toLowerCase().includes(kw)) {
        return false;
      }
      return true;
    });
  }, [detailQuery.data, taskFilters]);

  const openCreateModal = () => {
    setProjectForm({
      code: suggestProjectCode(),
      name: '',
      description: '',
      ownerId: '',
      startDate: '',
      endDate: '',
    });
    setCreateModalOpen(true);
  };

  const enterProject = (projectId: string) => {
    setActiveProjectId(projectId);
    setSelectedTaskId(null);
    setTaskFilters({ keyword: '', versionId: '', priority: '' });
  };

  const handleDrop = (status: CollabTask['status']) => {
    if (!draggingTaskId) return;
    const task = detailQuery.data?.tasks.find((item) => item.id === draggingTaskId);
    setDraggingTaskId(null);
    if (!task || task.status === status) return;
    updateTaskMutation.mutate({ id: task.id, payload: { status } });
  };

  /* 一级：项目台账列定义 */
  const projectColumns: Array<DataTableColumn<ProjectListItem>> = [
    {
      id: 'name',
      header: '项目名称',
      cell: ({ row }) => (
        <div className="min-w-[180px]">
          <p className="font-medium text-ink">{row.original.name}</p>
          <p className="num text-xs text-ink-3">{row.original.code}</p>
        </div>
      ),
    },
    {
      id: 'owner',
      header: '负责人',
      cell: ({ row }) => <span className="text-ink-2">{row.original.ownerName ?? '—'}</span>,
    },
    {
      id: 'dates',
      header: '计划周期',
      cell: ({ row }) => (
        <span className="num text-xs text-ink-2">
          {formatDateRange(row.original.startDate, row.original.endDate)}
        </span>
      ),
    },
    {
      id: 'progress',
      header: '任务进度',
      cell: ({ row }) => (
        <div className="flex min-w-[140px] items-center gap-2.5">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${row.original.progress}%` }} />
          </div>
          <span className="num shrink-0 text-xs text-ink-2">
            {row.original.progress}%（{row.original.doneCount}/{row.original.taskCount}）
          </span>
        </div>
      ),
    },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusTag
          tone={row.original.status === 'active' ? 'info' : 'neutral'}
          label={row.original.status === 'active' ? '进行中' : '已归档'}
        />
      ),
    },
    {
      id: 'updatedAt',
      header: '最近更新',
      cell: ({ row }) => <span className="num text-xs text-ink-3">{formatTime(row.original.updatedAt)}</span>,
    },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <Button
          size="sm"
          variant="ghost"
          onClick={(e) => {
            e.stopPropagation();
            enterProject(row.original.id);
          }}
        >
          进入项目
          <ArrowRight className="h-3.5 w-3.5" />
        </Button>
      ),
    },
  ];

  /* 二级：任务台账列定义 */
  const taskColumns: Array<DataTableColumn<CollabTask>> = [
    {
      id: 'title',
      header: '任务标题',
      cell: ({ row }) => (
        <div className="min-w-[200px]">
          <p className="font-medium text-ink">{row.original.title}</p>
          {row.original.description && (
            <p className="mt-0.5 line-clamp-1 text-xs text-ink-3">{row.original.description}</p>
          )}
        </div>
      ),
    },
    {
      id: 'version',
      header: '所属版本',
      cell: ({ row }) => <span className="text-xs text-ink-2">{row.original.versionName ?? '未归属版本'}</span>,
    },
    {
      id: 'status',
      header: '状态',
      cell: ({ row }) => {
        const meta = TASK_STATUS_MAP[row.original.status] ?? {
          label: row.original.status,
          tone: 'neutral' as StatusTone,
        };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'priority',
      header: '优先级',
      cell: ({ row }) => {
        const meta = PRIORITY_MAP[row.original.priority] ?? {
          label: row.original.priority,
          tone: 'neutral' as StatusTone,
        };
        return <StatusTag tone={meta.tone} label={meta.label} />;
      },
    },
    {
      id: 'assignee',
      header: '负责人',
      cell: ({ row }) => <span className="text-ink-2">{row.original.assigneeName ?? '未指派'}</span>,
    },
    {
      id: 'dueDate',
      header: '截止日期',
      cell: ({ row }) => <span className="num text-xs text-ink-2">{row.original.dueDate ?? '—'}</span>,
    },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <Button
          size="sm"
          variant="ghost"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedTaskId(row.original.id);
          }}
        >
          详情
        </Button>
      ),
    },
  ];

  /* -------------------- 一级视图：全宽项目台账 -------------------- */
  if (!activeProjectId) {
    return (
      <div className="space-y-5">
        <PageHeader
          title="轻量项目"
          description="以项目台账统一管理计划周期、任务进度与版本交付，点击任意项目进入工作区。"
          actions={
            <Button onClick={openCreateModal}>
              <Plus className="h-4 w-4" /> 新建项目
            </Button>
          }
        />

        <FilterBar
          fields={projectFilterFields}
          value={projectFilters}
          onChange={setProjectFilters}
          onReset={() => setProjectFilters({ keyword: '', status: '', ownerId: '' })}
        />

        <DataTable
          columns={projectColumns}
          data={filteredProjects}
          rowKey={(row) => row.id}
          loading={projectsQuery.isLoading}
          onRowClick={(row) => enterProject(row.id)}
          emptyTitle="暂无项目"
          emptyDescription="点击右上角「新建项目」创建第一个跨部门协同项目。"
        />

        {/* 新建项目居中弹窗 */}
        <Modal
          open={createModalOpen}
          title="新建项目"
          description="创建后可进入项目工作区维护版本与任务列表。"
          onClose={() => setCreateModalOpen(false)}
          footer={
            <>
              <Button variant="outline" onClick={() => setCreateModalOpen(false)}>
                取消
              </Button>
              <Button
                disabled={createProjectMutation.isPending || !projectForm.name.trim() || !projectForm.code.trim()}
                onClick={() => createProjectMutation.mutate()}
              >
                {createProjectMutation.isPending ? '创建中…' : '创建项目'}
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="项目名称" required>
                <Input
                  placeholder="例如：一号车间数字化升级"
                  value={projectForm.name}
                  onChange={(e) => setProjectForm({ ...projectForm, name: e.target.value })}
                />
              </FormField>
              <FormField label="项目编码" required hint="唯一编号，可保留自动生成值">
                <Input
                  className="num"
                  placeholder="PRJ-2026-001"
                  value={projectForm.code}
                  onChange={(e) => setProjectForm({ ...projectForm, code: e.target.value })}
                />
              </FormField>
            </div>
            <FormField label="项目负责人">
              <Select
                value={projectForm.ownerId}
                onChange={(e) => setProjectForm({ ...projectForm, ownerId: e.target.value })}
              >
                <option value="">默认自己</option>
                {(peopleQuery.data ?? []).map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="开始日期">
                <Input
                  type="date"
                  value={projectForm.startDate}
                  onChange={(e) => setProjectForm({ ...projectForm, startDate: e.target.value })}
                />
              </FormField>
              <FormField label="结束日期">
                <Input
                  type="date"
                  value={projectForm.endDate}
                  onChange={(e) => setProjectForm({ ...projectForm, endDate: e.target.value })}
                />
              </FormField>
            </div>
            <FormField label="项目描述">
              <Textarea
                rows={3}
                placeholder="补充项目目标、交付里程碑或参与范围（可选）"
                value={projectForm.description}
                onChange={(e) => setProjectForm({ ...projectForm, description: e.target.value })}
              />
            </FormField>
          </div>
        </Modal>
      </div>
    );
  }

  /* -------------------- 二级视图：项目工作区 -------------------- */
  const project = detailQuery.data;

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="text-ink-2 transition hover:text-ink"
              onClick={() => {
                setActiveProjectId(null);
                setSelectedTaskId(null);
              }}
            >
              轻量项目
            </button>
            <span className="text-ink-3">/</span>
            <span className="font-medium text-ink">{project?.name ?? '项目工作区'}</span>
          </div>
        }
        title={project?.name ?? '加载项目中…'}
        description={
          project
            ? `${project.code} · 负责人 ${project.ownerName ?? '—'} · 周期 ${formatDateRange(project.startDate, project.endDate)}`
            : undefined
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => setTimelineOpen(true)}>
              <Clock3 className="h-4 w-4" /> 项目动态
            </Button>
            {project?.canManage && (
              <Button variant="outline" onClick={() => setVersionsOpen(true)}>
                <GitBranch className="h-4 w-4" /> 版本管理（{project.versions.length}）
              </Button>
            )}
            <Button onClick={() => setTaskCreateOpen(true)}>
              <Plus className="h-4 w-4" /> 新建任务
            </Button>
          </div>
        }
      />

      {/* 项目精简摘要条 */}
      {project && (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
            <div className="space-y-1">
              {project.description && <p className="text-sm text-ink-2">{project.description}</p>}
              <div className="flex flex-wrap items-center gap-3 text-xs text-ink-3">
                <span className="inline-flex items-center gap-1">
                  <Users className="h-3.5 w-3.5" /> 共 <strong className="num text-ink">{project.tasks.length}</strong> 项任务
                </span>
                <span>
                  已完成 <strong className="num text-success">{project.statusCounts.done}</strong>
                </span>
                <span>
                  进行中 <strong className="num text-primary">{project.statusCounts.in_progress}</strong>
                </span>
                <span>
                  待评审 <strong className="num text-warning">{project.statusCounts.review}</strong>
                </span>
              </div>
            </div>
            <div className="flex min-w-[200px] items-center gap-3">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${project.progress}%` }} />
              </div>
              <span className="num text-sm font-semibold text-ink">{project.progress}%</span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* 任务工具栏：筛选 + 列表/看板分段切换 */}
      <FilterBar
        fields={taskFilterFields}
        value={taskFilters}
        onChange={setTaskFilters}
        onReset={() => setTaskFilters({ keyword: '', versionId: '', priority: '' })}
        extra={
          <div className="inline-flex rounded-control border border-line bg-muted/60 p-0.5">
            <button
              type="button"
              onClick={() => setWorkspaceView('table')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition ${
                workspaceView === 'table' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
              }`}
            >
              <List className="h-3.5 w-3.5" /> 任务列表
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceView('board')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium transition ${
                workspaceView === 'board' ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" /> 任务看板
            </button>
          </div>
        }
      />

      {/* 任务列表或 4 列拖拽看板 */}
      {workspaceView === 'table' ? (
        <DataTable
          columns={taskColumns}
          data={filteredTasks}
          rowKey={(task) => task.id}
          loading={detailQuery.isLoading}
          onRowClick={(task) => setSelectedTaskId(task.id)}
          emptyTitle="当前条件下暂无任务"
          emptyDescription="点击右上角「新建任务」添加工作项，或清空筛选条件。"
        />
      ) : (
        <div className="grid gap-3 lg:grid-cols-4">
          {COLUMNS.map((column) => {
            const tasks = filteredTasks.filter((task) => task.status === column.status);
            return (
              <div
                key={column.status}
                className="rounded-card border border-line bg-muted/45 p-3"
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => handleDrop(column.status)}
              >
                <div className="mb-3 flex items-center justify-between px-1">
                  <StatusTag tone={column.tone} label={column.label} />
                  <span className="num text-xs font-medium text-ink-3">{tasks.length}</span>
                </div>
                <div className="space-y-2.5">
                  {tasks.map((task) => {
                    const pMeta = PRIORITY_MAP[task.priority] ?? {
                      label: task.priority,
                      tone: 'neutral' as StatusTone,
                    };
                    return (
                      <div
                        key={task.id}
                        draggable
                        onDragStart={() => setDraggingTaskId(task.id)}
                        onDragEnd={() => setDraggingTaskId(null)}
                        onClick={() => setSelectedTaskId(task.id)}
                        className={`cursor-grab rounded-xl border border-line bg-surface p-3 transition hover:border-primary/40 ${
                          selectedTaskId === task.id ? 'ring-2 ring-primary/40' : ''
                        }`}
                      >
                        <p className="text-sm font-medium text-ink">{task.title}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-ink-3">
                          <StatusTag tone={pMeta.tone} label={pMeta.label} />
                          {task.versionName && <span className="truncate">{task.versionName}</span>}
                        </div>
                        <div className="mt-2 flex items-center justify-between text-xs text-ink-3">
                          <span>{task.assigneeName ?? '未指派'}</span>
                          {task.dueDate && <span className="num">截止 {task.dueDate}</span>}
                        </div>
                      </div>
                    );
                  })}
                  {tasks.length === 0 && (
                    <p className="rounded-xl border border-dashed border-line px-2 py-6 text-center text-xs text-ink-3">
                      拖拽任务到此处
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 抽屉 1：新建任务 */}
      <FormDrawer
        open={taskCreateOpen}
        title="新建任务"
        description={project ? `所属项目：${project.name}` : undefined}
        width="md"
        onClose={() => setTaskCreateOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setTaskCreateOpen(false)}>
              取消
            </Button>
            <Button
              disabled={createTaskMutation.isPending || !taskForm.title.trim()}
              onClick={() => createTaskMutation.mutate()}
            >
              {createTaskMutation.isPending ? '保存中…' : '创建任务'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="任务标题" required>
            <Input
              placeholder="简明描述需要完成的交付项"
              value={taskForm.title}
              onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="所属版本">
              <Select
                value={taskForm.versionId}
                onChange={(e) => setTaskForm({ ...taskForm, versionId: e.target.value })}
              >
                <option value="">暂不归属版本</option>
                {(project?.versions ?? []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="负责人">
              <Select
                value={taskForm.assigneeId}
                onChange={(e) => setTaskForm({ ...taskForm, assigneeId: e.target.value })}
              >
                <option value="">未指派</option>
                {(peopleQuery.data ?? []).map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="优先级">
              <Select
                value={taskForm.priority}
                onChange={(e) => setTaskForm({ ...taskForm, priority: e.target.value })}
              >
                {Object.entries(PRIORITY_MAP).map(([value, meta]) => (
                  <option key={value} value={value}>
                    {meta.label}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="截止日期">
              <Input
                type="date"
                value={taskForm.dueDate}
                onChange={(e) => setTaskForm({ ...taskForm, dueDate: e.target.value })}
              />
            </FormField>
          </div>
          <FormField label="任务描述">
            <Textarea
              rows={4}
              placeholder="补充验收标准、关联资料或依赖说明（可选）"
              value={taskForm.description}
              onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })}
            />
          </FormField>
        </div>
      </FormDrawer>

      {/* 抽屉 2：版本管理 */}
      <FormDrawer
        open={versionsOpen}
        title="版本管理"
        description="按迭代或交付里程碑对任务进行分组追踪。"
        width="md"
        onClose={() => setVersionsOpen(false)}
      >
        <div className="space-y-5">
          <div className="space-y-3 rounded-xl border border-line bg-muted/45 p-4">
            <p className="text-[13px] font-semibold text-ink">新增版本</p>
            <FormField label="版本名称" required>
              <Input
                placeholder="例如：v1.2 试产验收"
                value={versionForm.name}
                onChange={(e) => setVersionForm({ ...versionForm, name: e.target.value })}
              />
            </FormField>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="开始日期">
                <Input
                  type="date"
                  value={versionForm.startDate}
                  onChange={(e) => setVersionForm({ ...versionForm, startDate: e.target.value })}
                />
              </FormField>
              <FormField label="结束日期">
                <Input
                  type="date"
                  value={versionForm.endDate}
                  onChange={(e) => setVersionForm({ ...versionForm, endDate: e.target.value })}
                />
              </FormField>
            </div>
            <Button
              size="sm"
              disabled={!versionForm.name.trim() || createVersionMutation.isPending}
              onClick={() => createVersionMutation.mutate()}
            >
              <Plus className="h-3.5 w-3.5" /> 添加版本
            </Button>
          </div>

          <div className="space-y-2.5">
            <p className="text-[13px] font-semibold text-ink">已有版本（{project?.versions.length ?? 0}）</p>
            {(project?.versions ?? []).map((v) => (
              <div key={v.id} className="flex items-center justify-between rounded-xl border border-line bg-surface p-3">
                <div>
                  <p className="text-sm font-medium text-ink">{v.name}</p>
                  <p className="num mt-0.5 text-xs text-ink-3">{formatDateRange(v.startDate, v.endDate)}</p>
                </div>
                <StatusTag
                  tone={v.status === 'done' ? 'success' : 'info'}
                  label={v.status === 'done' ? '已完成' : '进行中'}
                />
              </div>
            ))}
            {(project?.versions ?? []).length === 0 && (
              <p className="text-sm text-ink-3">尚未建立版本，可在上方添加。</p>
            )}
          </div>
        </div>
      </FormDrawer>

      {/* 抽屉 3：项目动态（中文化状态轨迹） */}
      <FormDrawer
        open={timelineOpen}
        title="项目动态"
        description="按时间倒序记录项目、版本与任务关键变更。"
        width="md"
        onClose={() => setTimelineOpen(false)}
      >
        <div className="space-y-3">
          {(timelineQuery.data?.items ?? []).map((item) => (
            <div key={item.id} className="border-l-2 border-line py-0.5 pl-3.5">
              <p className="text-sm text-ink">
                <span className="font-medium">{item.actorName ?? '成员'}</span>{' '}
                <span className="text-ink-2">{ACTIVITY_LABEL[item.action] ?? item.action}</span>
                {typeof item.detail?.title === 'string' ? `「${item.detail.title}」` : ''}
                {item.action === 'task.status_changed' && item.detail?.from && item.detail?.to
                  ? `（${translateStatus(item.detail.from)} → ${translateStatus(item.detail.to)}）`
                  : ''}
              </p>
              <p className="num mt-1 text-xs text-ink-3">{formatTime(item.createdAt)}</p>
            </div>
          ))}
          {!timelineQuery.isLoading && (timelineQuery.data?.items ?? []).length === 0 && (
            <EmptyState variant="inline" title="暂无项目动态" description="任务创建或状态变更后会自动记录在此。" />
          )}
        </div>
      </FormDrawer>

      {/* 抽屉 4：任务详情与评论 */}
      <FormDrawer
        open={Boolean(selectedTaskId)}
        title={taskDetailQuery.data?.title ?? '任务详情'}
        description={
          taskDetailQuery.data
            ? `${taskDetailQuery.data.versionName ?? '未归属版本'} · 创建于 ${formatTime(taskDetailQuery.data.createdAt)}`
            : undefined
        }
        width="lg"
        onClose={() => {
          setSelectedTaskId(null);
          setCommentText('');
        }}
      >
        {taskDetailQuery.data && (
          <div className="space-y-5">
            <div className="grid gap-3 rounded-xl border border-line bg-muted/45 p-4 sm:grid-cols-3">
              <FormField label="当前状态">
                <Select
                  value={taskDetailQuery.data.status}
                  onChange={(e) =>
                    updateTaskMutation.mutate({ id: taskDetailQuery.data.id, payload: { status: e.target.value } })
                  }
                >
                  {COLUMNS.map((col) => (
                    <option key={col.status} value={col.status}>
                      {col.label}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="优先级">
                <Select
                  value={taskDetailQuery.data.priority}
                  onChange={(e) =>
                    updateTaskMutation.mutate({ id: taskDetailQuery.data.id, payload: { priority: e.target.value } })
                  }
                >
                  {Object.entries(PRIORITY_MAP).map(([value, meta]) => (
                    <option key={value} value={value}>
                      {meta.label}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField label="负责人">
                <Select
                  value={taskDetailQuery.data.assigneeId ?? ''}
                  onChange={(e) =>
                    updateTaskMutation.mutate({
                      id: taskDetailQuery.data.id,
                      payload: { assigneeId: e.target.value || null },
                    })
                  }
                >
                  <option value="">未指派</option>
                  {(peopleQuery.data ?? []).map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            <div className="space-y-1.5">
              <p className="text-[13px] font-medium text-ink-2">任务说明</p>
              <div className="whitespace-pre-wrap rounded-xl border border-line bg-surface p-4 text-sm leading-relaxed text-ink">
                {taskDetailQuery.data.description || '暂无详细说明'}
              </div>
            </div>

            <div className="space-y-3 border-t border-line pt-4">
              <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
                <MessageSquare className="h-4 w-4 text-ink-3" /> 评论讨论（{taskDetailQuery.data.comments?.length ?? 0}）
              </p>
              <div className="space-y-2.5">
                {(taskDetailQuery.data.comments ?? []).map((comment) => (
                  <div key={comment.id} className="rounded-xl border border-line bg-muted/45 px-3.5 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-ink">{comment.authorName ?? '成员'}</span>
                      <span className="num text-xs text-ink-3">{formatTime(comment.createdAt)}</span>
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-sm text-ink-2">{comment.content}</p>
                  </div>
                ))}
                {(taskDetailQuery.data.comments ?? []).length === 0 && (
                  <p className="text-sm text-ink-3">暂无评论，欢迎在下方补充进展或提问。</p>
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  placeholder="输入评论内容…"
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && commentText.trim() && !commentMutation.isPending) {
                      commentMutation.mutate();
                    }
                  }}
                />
                <Button disabled={!commentText.trim() || commentMutation.isPending} onClick={() => commentMutation.mutate()}>
                  <Send className="h-3.5 w-3.5" /> 发送
                </Button>
              </div>
            </div>
          </div>
        )}
      </FormDrawer>
    </div>
  );
}
