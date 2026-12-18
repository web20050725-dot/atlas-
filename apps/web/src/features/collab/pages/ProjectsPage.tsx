import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Clock3, FolderKanban, MessageSquare, Plus, Send, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { collabApi, type CollabTask } from '@/features/collab/api';
import { orgApi } from '@/features/org/api';
import { queryKeys } from '@/lib/query';

const inputClass =
  'w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-slate-400';

const COLUMNS: Array<{ status: CollabTask['status']; label: string }> = [
  { status: 'todo', label: '待处理' },
  { status: 'in_progress', label: '进行中' },
  { status: 'review', label: '待评审' },
  { status: 'done', label: '已完成' },
];

const PRIORITY_LABEL: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  urgent: '紧急',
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

export default function ProjectsPage() {
  const queryClient = useQueryClient();
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [showProjectForm, setShowProjectForm] = useState(false);
  const [projectForm, setProjectForm] = useState({ code: '', name: '', description: '', ownerId: '', startDate: '', endDate: '' });
  const [versionName, setVersionName] = useState('');
  const [taskForm, setTaskForm] = useState({
    title: '',
    description: '',
    versionId: '',
    assigneeId: '',
    priority: 'medium',
    dueDate: '',
  });
  const [commentText, setCommentText] = useState('');
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);

  const projectsQuery = useQuery({ queryKey: queryKeys.collab.projects, queryFn: collabApi.projects });
  const peopleQuery = useQuery({ queryKey: queryKeys.org.people({ status: 'active' }), queryFn: () => orgApi.people() });

  useEffect(() => {
    if (!selectedProjectId && projectsQuery.data?.items.length) {
      const firstId = projectsQuery.data.items[0]?.id;
      if (firstId) setSelectedProjectId(firstId);
    }
  }, [projectsQuery.data, selectedProjectId]);

  const detailQuery = useQuery({
    queryKey: queryKeys.collab.project(selectedProjectId ?? ''),
    queryFn: () => collabApi.projectDetail(selectedProjectId!),
    enabled: Boolean(selectedProjectId),
  });
  const timelineQuery = useQuery({
    queryKey: queryKeys.collab.timeline(selectedProjectId ?? ''),
    queryFn: () => collabApi.projectTimeline(selectedProjectId!),
    enabled: Boolean(selectedProjectId),
  });
  const taskDetailQuery = useQuery({
    queryKey: queryKeys.collab.task(selectedTaskId ?? ''),
    queryFn: () => collabApi.taskDetail(selectedTaskId!),
    enabled: Boolean(selectedTaskId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.collab.all });
  };

  const createProjectMutation = useMutation({
    mutationFn: () =>
      collabApi.createProject({
        code: projectForm.code.trim(),
        name: projectForm.name.trim(),
        description: projectForm.description.trim() || undefined,
        ownerId: projectForm.ownerId || undefined,
        startDate: projectForm.startDate || undefined,
        endDate: projectForm.endDate || undefined,
      }),
    onSuccess: (project) => {
      toast.success('项目已创建');
      setShowProjectForm(false);
      setProjectForm({ code: '', name: '', description: '', ownerId: '', startDate: '', endDate: '' });
      setSelectedProjectId(project.id);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const createVersionMutation = useMutation({
    mutationFn: () => collabApi.createProjectVersion(selectedProjectId!, { name: versionName.trim() }),
    onSuccess: () => {
      toast.success('版本已创建');
      setVersionName('');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const createTaskMutation = useMutation({
    mutationFn: () =>
      collabApi.createTask(selectedProjectId!, {
        title: taskForm.title.trim(),
        description: taskForm.description.trim() || undefined,
        versionId: taskForm.versionId || null,
        assigneeId: taskForm.assigneeId || null,
        priority: taskForm.priority,
        dueDate: taskForm.dueDate || null,
      }),
    onSuccess: () => {
      toast.success('任务已创建');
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
    mutationFn: () => collabApi.addTaskComment(selectedTaskId!, commentText.trim()),
    onSuccess: () => {
      toast.success('评论已发表');
      setCommentText('');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const selectedSummary = useMemo(
    () => (projectsQuery.data?.items ?? []).find((item) => item.id === selectedProjectId),
    [projectsQuery.data, selectedProjectId],
  );

  const handleDrop = (status: CollabTask['status']) => {
    if (!draggingTaskId) return;
    const task = detailQuery.data?.tasks.find((item) => item.id === draggingTaskId);
    setDraggingTaskId(null);
    if (!task || task.status === status) return;
    updateTaskMutation.mutate({ id: task.id, payload: { status } });
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="轻量项目"
        description="项目 / 版本 / 任务看板 / 评论 / 时间线，支持拖拽调整任务状态。"
      />

      <div className="grid gap-4 xl:grid-cols-[280px_1fr]">
        <div className="space-y-3">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2 text-base">
                  <FolderKanban className="h-4 w-4" /> 项目
                </CardTitle>
                <Button size="sm" variant="ghost" onClick={() => setShowProjectForm(!showProjectForm)}>
                  <Plus className="h-4 w-4" /> 新建
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-2">
              {showProjectForm && (
                <div className="space-y-2 rounded-control border border-line p-2">
                  <input className={inputClass} placeholder="项目编码（唯一）" value={projectForm.code} onChange={(e) => setProjectForm({ ...projectForm, code: e.target.value })} />
                  <input className={inputClass} placeholder="项目名称" value={projectForm.name} onChange={(e) => setProjectForm({ ...projectForm, name: e.target.value })} />
                  <input className={inputClass} placeholder="描述（可选）" value={projectForm.description} onChange={(e) => setProjectForm({ ...projectForm, description: e.target.value })} />
                  <select className={inputClass} value={projectForm.ownerId} onChange={(e) => setProjectForm({ ...projectForm, ownerId: e.target.value })}>
                    <option value="">负责人：默认自己</option>
                    {(peopleQuery.data ?? []).map((person) => (
                      <option key={person.id} value={person.id}>{person.name}</option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-2">
                    <input type="date" className={inputClass} value={projectForm.startDate} onChange={(e) => setProjectForm({ ...projectForm, startDate: e.target.value })} />
                    <input type="date" className={inputClass} value={projectForm.endDate} onChange={(e) => setProjectForm({ ...projectForm, endDate: e.target.value })} />
                  </div>
                  <Button
                    size="sm"
                    className="w-full"
                    disabled={createProjectMutation.isPending || !projectForm.code.trim() || !projectForm.name.trim()}
                    onClick={() => createProjectMutation.mutate()}
                  >
                    创建项目
                  </Button>
                </div>
              )}
              {(projectsQuery.data?.items ?? []).map((project) => (
                <button
                  key={project.id}
                  type="button"
                  onClick={() => {
                    setSelectedProjectId(project.id);
                    setSelectedTaskId(null);
                  }}
                  className={`w-full rounded-control border px-3 py-2 text-left ${
                    selectedProjectId === project.id ? 'border-slate-400 bg-muted' : 'border-line hover:bg-muted'
                  }`}
                >
                  <p className="text-sm font-medium text-ink">{project.name}</p>
                  <p className="text-xs text-ink-3">{project.code} · 进度 {project.progress}%</p>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-slate-200">
                    <div className="h-full rounded bg-slate-700" style={{ width: `${project.progress}%` }} />
                  </div>
                </button>
              ))}
              {!projectsQuery.isLoading && (projectsQuery.data?.items ?? []).length === 0 && (
                <p className="text-xs text-ink-3">暂无项目，点击新建开始。</p>
              )}
            </CardContent>
          </Card>

          {selectedProjectId && detailQuery.data?.canManage && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">版本</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <div className="flex gap-1">
                  <input className={inputClass} placeholder="版本名称" value={versionName} onChange={(e) => setVersionName(e.target.value)} />
                  <Button size="sm" disabled={!versionName.trim() || createVersionMutation.isPending} onClick={() => createVersionMutation.mutate()}>
                    添加
                  </Button>
                </div>
                {(detailQuery.data.versions ?? []).map((version) => (
                  <p key={version.id} className="text-xs text-ink-2">
                    {version.name} · {version.status === 'done' ? '已完成' : '进行中'}
                  </p>
                ))}
              </CardContent>
            </Card>
          )}
        </div>

        {selectedProjectId && detailQuery.data && (
          <div className="space-y-4">
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-lg">{detailQuery.data.name}</CardTitle>
                    <CardDescription>
                      {detailQuery.data.code} · 负责人 {detailQuery.data.ownerName ?? '—'} · 进度 {detailQuery.data.progress}%
                      {selectedSummary?.taskCount ? ` · 任务 ${selectedSummary.doneCount}/${selectedSummary.taskCount}` : ''}
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-ink-3">
                    <Users className="h-3.5 w-3.5" /> {detailQuery.data.versions.length} 个版本
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {detailQuery.data.description && <p className="text-sm text-ink-2">{detailQuery.data.description}</p>}
                <div className="flex flex-wrap gap-2">
                  {(detailQuery.data.versions ?? []).map((version) => (
                    <span key={version.id} className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-ink-2">
                      {version.name}
                    </span>
                  ))}
                </div>
                <div className="grid gap-2 rounded-control border border-line p-3 sm:grid-cols-5">
                  <input className={`${inputClass} sm:col-span-2`} placeholder="新任务标题" value={taskForm.title} onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })} />
                  <select className={inputClass} value={taskForm.versionId} onChange={(e) => setTaskForm({ ...taskForm, versionId: e.target.value })}>
                    <option value="">无版本</option>
                    {(detailQuery.data.versions ?? []).map((version) => (
                      <option key={version.id} value={version.id}>{version.name}</option>
                    ))}
                  </select>
                  <select className={inputClass} value={taskForm.assigneeId} onChange={(e) => setTaskForm({ ...taskForm, assigneeId: e.target.value })}>
                    <option value="">未指派</option>
                    {(peopleQuery.data ?? []).map((person) => (
                      <option key={person.id} value={person.id}>{person.name}</option>
                    ))}
                  </select>
                  <select className={inputClass} value={taskForm.priority} onChange={(e) => setTaskForm({ ...taskForm, priority: e.target.value })}>
                    {Object.entries(PRIORITY_LABEL).map(([value, label]) => (
                      <option key={value} value={value}>优先级：{label}</option>
                    ))}
                  </select>
                  <input className={`${inputClass} sm:col-span-2`} placeholder="任务描述（可选）" value={taskForm.description} onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })} />
                  <input type="date" className={inputClass} value={taskForm.dueDate} onChange={(e) => setTaskForm({ ...taskForm, dueDate: e.target.value })} />
                  <Button
                    size="sm"
                    className="sm:col-span-2"
                    disabled={createTaskMutation.isPending || !taskForm.title.trim()}
                    onClick={() => createTaskMutation.mutate()}
                  >
                    添加任务
                  </Button>
                </div>
              </CardContent>
            </Card>

            <div className="grid gap-3 lg:grid-cols-4">
              {COLUMNS.map((column) => {
                const tasks = detailQuery.data.tasks.filter((task) => task.status === column.status);
                return (
                  <div
                    key={column.status}
                    className="rounded-card border border-line bg-muted/60 p-2"
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={() => handleDrop(column.status)}
                  >
                    <p className="mb-2 px-1 text-xs font-medium text-ink-2">
                      {column.label}（{tasks.length}）
                    </p>
                    <div className="space-y-2">
                      {tasks.map((task) => (
                        <div
                          key={task.id}
                          draggable
                          onDragStart={() => setDraggingTaskId(task.id)}
                          onDragEnd={() => setDraggingTaskId(null)}
                          onClick={() => setSelectedTaskId(task.id)}
                          className={`cursor-grab rounded-control border border-line bg-white p-2 ${
                            selectedTaskId === task.id ? 'ring-2 ring-slate-400' : ''
                          }`}
                        >
                          <p className="text-sm font-medium text-ink">{task.title}</p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-3">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5">{PRIORITY_LABEL[task.priority] ?? task.priority}</span>
                            {task.versionName && <span>{task.versionName}</span>}
                            {task.dueDate && <span>截止 {task.dueDate}</span>}
                          </div>
                          <p className="mt-1 text-[11px] text-ink-3">{task.assigneeName ?? '未指派'}</p>
                        </div>
                      ))}
                      {tasks.length === 0 && <p className="px-1 py-3 text-center text-[11px] text-ink-3">拖拽任务到此处</p>}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              {selectedTaskId && taskDetailQuery.data && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base">{taskDetailQuery.data.title}</CardTitle>
                    <CardDescription>
                      {PRIORITY_LABEL[taskDetailQuery.data.priority]}优先级 · {taskDetailQuery.data.assigneeName ?? '未指派'}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        className={inputClass}
                        value={taskDetailQuery.data.status}
                        onChange={(e) => updateTaskMutation.mutate({ id: taskDetailQuery.data.id, payload: { status: e.target.value } })}
                      >
                        {COLUMNS.map((column) => (
                          <option key={column.status} value={column.status}>{column.label}</option>
                        ))}
                      </select>
                    </div>
                    {taskDetailQuery.data.description && (
                      <p className="whitespace-pre-wrap rounded-control bg-muted p-3 text-sm text-ink-2">
                        {taskDetailQuery.data.description}
                      </p>
                    )}
                    <div className="space-y-2 border-t border-line pt-3">
                      <p className="flex items-center gap-1 text-xs font-medium text-ink-2">
                        <MessageSquare className="h-3.5 w-3.5" /> 评论（{taskDetailQuery.data.comments?.length ?? 0}）
                      </p>
                      {(taskDetailQuery.data.comments ?? []).map((comment) => (
                        <div key={comment.id} className="rounded-control bg-muted px-3 py-2 text-xs text-ink-2">
                          <p className="font-medium text-ink">{comment.authorName ?? '成员'}</p>
                          <p className="mt-0.5 whitespace-pre-wrap">{comment.content}</p>
                          <p className="mt-0.5 text-[11px] text-ink-3">{formatTime(comment.createdAt)}</p>
                        </div>
                      ))}
                      <div className="flex gap-2">
                        <input className={inputClass} placeholder="写评论…" value={commentText} onChange={(e) => setCommentText(e.target.value)} />
                        <Button size="sm" disabled={!commentText.trim() || commentMutation.isPending} onClick={() => commentMutation.mutate()}>
                          <Send className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Clock3 className="h-4 w-4" /> 时间线
                  </CardTitle>
                </CardHeader>
                <CardContent className="max-h-[360px] space-y-2 overflow-auto">
                  {(timelineQuery.data?.items ?? []).map((item) => (
                    <div key={item.id} className="border-l-2 border-line pl-3 text-xs">
                      <p className="text-ink">
                        <span className="font-medium">{item.actorName ?? '成员'}</span>{' '}
                        {ACTIVITY_LABEL[item.action] ?? item.action}
                        {typeof item.detail?.title === 'string' ? `：${item.detail.title}` : ''}
                        {item.action === 'task.status_changed' && item.detail?.from && item.detail?.to
                          ? `（${item.detail.from} → ${item.detail.to}）`
                          : ''}
                      </p>
                      <p className="mt-0.5 text-[11px] text-ink-3">{formatTime(item.createdAt)}</p>
                    </div>
                  ))}
                  {(timelineQuery.data?.items ?? []).length === 0 && (
                    <p className="text-xs text-ink-3">暂无项目动态</p>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}