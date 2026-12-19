import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  MapPin,
  Plus,
  Repeat,
  Users,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  Select,
  StatusTag,
  Switch,
  Textarea,
} from '@atlas/ui-web';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { collabApi, type ScheduleOccurrence } from '@/features/collab/api';
import { orgApi } from '@/features/org/api';
import { queryKeys } from '@/lib/query';

type ViewMode = 'month' | 'week' | 'day';

const RRULE_LABEL: Record<string, string> = {
  'FREQ=DAILY': '每天重复',
  'FREQ=WEEKLY': '每周重复',
  'FREQ=WEEKLY;BYDAY=MO,WE,FR': '每周一、三、五',
  'FREQ=MONTHLY': '每月重复',
};

function formatRecurrence(rule: string | null | undefined): string {
  if (!rule) return '不重复';
  return RRULE_LABEL[rule] ?? rule;
}

function dateKey(date: Date): string {
  return date.toLocaleDateString('sv-SE');
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function startOfWeek(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  const day = copy.getDay();
  copy.setDate(copy.getDate() - ((day + 6) % 7));
  return copy;
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function toLocalInput(date: Date): string {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60_000).toISOString().slice(0, 16);
}

export default function SchedulePage() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<ViewMode>('month');
  const [anchor, setAnchor] = useState(() => new Date());
  const [selectedOccurrence, setSelectedOccurrence] = useState<ScheduleOccurrence | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const makeDefaultWindow = (baseDate?: Date) => {
    const start = baseDate ? new Date(baseDate) : new Date();
    if (baseDate) {
      start.setHours(9, 0, 0, 0);
    } else {
      start.setMinutes(0, 0, 0);
      start.setHours(start.getHours() + 1);
    }
    const end = new Date(start.getTime() + 3_600_000);
    return { start: toLocalInput(start), end: toLocalInput(end) };
  };

  const initialWindow = useMemo(() => makeDefaultWindow(), []);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [startAt, setStartAt] = useState(initialWindow.start);
  const [endAt, setEndAt] = useState(initialWindow.end);
  const [allDay, setAllDay] = useState(false);
  const [recurrenceRule, setRecurrenceRule] = useState('');
  const [reminder, setReminder] = useState('15');
  const [participantIds, setParticipantIds] = useState<string[]>([]);

  const range = useMemo(() => {
    if (view === 'day') {
      const start = new Date(anchor);
      start.setHours(0, 0, 0, 0);
      const end = addDays(start, 1);
      return { start, end, days: [start] };
    }
    if (view === 'week') {
      const start = startOfWeek(anchor);
      const days = Array.from({ length: 7 }, (_, index) => addDays(start, index));
      return { start, end: addDays(start, 7), days };
    }
    const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const start = startOfWeek(first);
    const days = Array.from({ length: 42 }, (_, index) => addDays(start, index));
    return { start, end: addDays(start, 42), days };
  }, [anchor, view]);

  const schedulesQuery = useQuery({
    queryKey: queryKeys.collab.schedules({ from: range.start.toISOString(), to: range.end.toISOString() }),
    queryFn: () => collabApi.schedules({ from: range.start.toISOString(), to: range.end.toISOString() }),
  });
  const peopleQuery = useQuery({ queryKey: queryKeys.org.people({ status: 'active' }), queryFn: () => orgApi.people() });
  const detailQuery = useQuery({
    queryKey: queryKeys.collab.schedule(selectedOccurrence?.scheduleId ?? ''),
    queryFn: () => collabApi.scheduleDetail(selectedOccurrence?.scheduleId ?? ''),
    enabled: Boolean(selectedOccurrence?.scheduleId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.collab.all });
  };

  const openCreate = (day?: Date) => {
    const win = makeDefaultWindow(day);
    setStartAt(win.start);
    setEndAt(win.end);
    setTitle('');
    setDescription('');
    setLocation('');
    setAllDay(false);
    setRecurrenceRule('');
    setReminder('15');
    setParticipantIds([]);
    setCreateOpen(true);
  };

  const createMutation = useMutation({
    mutationFn: () =>
      collabApi.createSchedule({
        title: title.trim(),
        description: description.trim() || undefined,
        location: location.trim() || null,
        startAt: new Date(startAt).toISOString(),
        endAt: new Date(endAt).toISOString(),
        allDay,
        participantIds,
        recurrenceRule: recurrenceRule || null,
        reminderMinutes: reminder === 'off' ? null : Number(reminder),
      }),
    onSuccess: () => {
      toast.success('日程已创建');
      setCreateOpen(false);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const completeMutation = useMutation({
    mutationFn: (item: ScheduleOccurrence) => collabApi.completeSchedule(item.scheduleId, item.occurrenceStart),
    onSuccess: (result) => {
      toast.success(result.alreadyCompleted ? '该日程已完成' : '已标记完成');
      setSelectedOccurrence((prev) => (prev ? { ...prev, completed: true, completedAt: result.completedAt } : prev));
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const occurrencesByDay = useMemo(() => {
    const map = new Map<string, ScheduleOccurrence[]>();
    for (const item of schedulesQuery.data?.items ?? []) {
      const key = dateKey(new Date(item.occurrenceStart));
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return map;
  }, [schedulesQuery.data]);

  const move = (direction: -1 | 1) => {
    const next = new Date(anchor);
    if (view === 'day') next.setDate(next.getDate() + direction);
    else if (view === 'week') next.setDate(next.getDate() + direction * 7);
    else next.setMonth(next.getMonth() + direction);
    setAnchor(next);
  };

  const toggleParticipant = (id: string) => {
    setParticipantIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  /* 修复错月 Bug：月视图以 anchor 所在年月为准，而非网格首日 range.start */
  const titleText =
    view === 'month'
      ? `${anchor.getFullYear()} 年 ${anchor.getMonth() + 1} 月`
      : view === 'week'
        ? `${range.start.toLocaleDateString('zh-CN')} 当周`
        : anchor.toLocaleDateString('zh-CN');
  const todayKey = dateKey(new Date());

  return (
    <div className="space-y-5">
      <PageHeader
        title="日程"
        description="支持重复规则、参与人共享、完成标记与会前提醒，点击日期格可快速排程。"
        actions={
          <Button onClick={() => openCreate()}>
            <Plus className="h-4 w-4" /> 新建议程
          </Button>
        }
      />

      {/* 满宽日历主区 */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle className="flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-primary" />
              <span className="num">{titleText}</span>
            </CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 rounded-control border border-line bg-muted/60 p-0.5">
                <Button size="sm" variant="ghost" aria-label="上一周期" onClick={() => move(-1)}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setAnchor(new Date())}>
                  今天
                </Button>
                <Button size="sm" variant="ghost" aria-label="下一周期" onClick={() => move(1)}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              <div className="inline-flex rounded-control border border-line bg-muted/60 p-0.5">
                {(['month', 'week', 'day'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setView(mode)}
                    className={`rounded-md px-3 py-1 text-[13px] font-medium transition ${
                      view === mode ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink'
                    }`}
                  >
                    {mode === 'month' ? '月' : mode === 'week' ? '周' : '日'}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {view === 'day' ? (
            <div className="space-y-2.5">
              {(occurrencesByDay.get(dateKey(range.start)) ?? []).map((item) => (
                <OccurrenceCard
                  key={`${item.scheduleId}-${item.occurrenceStart}`}
                  item={item}
                  onSelect={() => setSelectedOccurrence(item)}
                  onComplete={() => completeMutation.mutate(item)}
                />
              ))}
              {(occurrencesByDay.get(dateKey(range.start)) ?? []).length === 0 && (
                <EmptyState
                  variant="inline"
                  title="当日暂无日程"
                  description="点击下方按钮为当天创建会议或待办排期。"
                  action={
                    <Button size="sm" onClick={() => openCreate(range.start)}>
                      <Plus className="h-4 w-4" /> 新建议程
                    </Button>
                  }
                />
              )}
            </div>
          ) : (
            <div className="grid grid-cols-7 gap-1.5">
              {['一', '二', '三', '四', '五', '六', '日'].map((weekday) => (
                <div key={weekday} className="py-1.5 text-center text-xs font-medium text-ink-3">
                  周{weekday}
                </div>
              ))}
              {range.days.map((day) => {
                const key = dateKey(day);
                const items = occurrencesByDay.get(key) ?? [];
                const isOutside = view === 'month' && day.getMonth() !== anchor.getMonth();
                const isToday = key === todayKey;
                return (
                  <div
                    key={key}
                    className={`group flex min-h-[112px] flex-col rounded-xl border p-2 transition ${
                      isToday
                        ? 'border-primary/50 bg-primary/5'
                        : isOutside
                          ? 'border-line/60 bg-muted/40 opacity-60'
                          : 'border-line bg-surface'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between">
                      <span
                        className={`num inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-xs font-medium ${
                          isToday ? 'bg-primary text-white' : 'text-ink-2'
                        }`}
                      >
                        {day.getDate()}
                      </span>
                      <button
                        type="button"
                        aria-label={`在 ${key} 新建议程`}
                        onClick={() => openCreate(day)}
                        className="rounded p-0.5 text-ink-3 opacity-0 transition hover:bg-muted hover:text-ink group-hover:opacity-100 focus:opacity-100"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="space-y-1">
                      {items.slice(0, 3).map((item) => (
                        <button
                          key={`${item.scheduleId}-${item.occurrenceStart}`}
                          type="button"
                          onClick={() => setSelectedOccurrence(item)}
                          className={`block w-full truncate rounded-md px-1.5 py-1 text-left text-xs transition ${
                            item.completed
                              ? 'bg-success/12 text-success line-through'
                              : 'bg-primary/10 text-ink hover:bg-primary/20'
                          }`}
                          title={`${formatTime(item.occurrenceStart)} ${item.title}`}
                        >
                          <span className="num mr-1 text-ink-3">{formatTime(item.occurrenceStart)}</span>
                          {item.title}
                        </button>
                      ))}
                      {items.length > 3 && (
                        <button
                          type="button"
                          onClick={() => {
                            setAnchor(day);
                            setView('day');
                          }}
                          className="num block px-1 text-xs text-primary hover:underline"
                        >
                          +{items.length - 3} 项更多
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 新建议程抽屉 */}
      <FormDrawer
        open={createOpen}
        title="新建议程"
        description="创建后自动同步至所有参与人日历并按设置提前提醒。"
        width="md"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              disabled={createMutation.isPending || !title.trim() || !startAt || !endAt}
              onClick={() => createMutation.mutate()}
            >
              {createMutation.isPending ? '创建中…' : '创建日程'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="日程标题" required>
            <Input
              placeholder="例如：产线周例会与交付排期评审"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="开始时间" required>
              <Input type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
            </FormField>
            <FormField label="结束时间" required>
              <Input type="datetime-local" value={endAt} onChange={(e) => setEndAt(e.target.value)} />
            </FormField>
          </div>
          <div className="flex items-center justify-between rounded-xl border border-line bg-muted/45 px-4 py-3">
            <div>
              <p className="text-[13px] font-medium text-ink">全天日程</p>
              <p className="text-xs text-ink-3">开启后按整日事件展示在日历顶部</p>
            </div>
            <Switch checked={allDay} onChange={setAllDay} />
          </div>
          <FormField label="地点或会议链接">
            <Input
              placeholder="例如：A 栋 302 会议室（可选）"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="重复规则">
              <Select value={recurrenceRule} onChange={(e) => setRecurrenceRule(e.target.value)}>
                <option value="">不重复</option>
                <option value="FREQ=DAILY">每天重复</option>
                <option value="FREQ=WEEKLY">每周重复</option>
                <option value="FREQ=WEEKLY;BYDAY=MO,WE,FR">每周一、三、五</option>
                <option value="FREQ=MONTHLY">每月重复</option>
              </Select>
            </FormField>
            <FormField label="会前提醒">
              <Select value={reminder} onChange={(e) => setReminder(e.target.value)}>
                <option value="15">会前 15 分钟提醒</option>
                <option value="60">会前 1 小时提醒</option>
                <option value="0">开始时提醒</option>
                <option value="off">不提醒</option>
              </Select>
            </FormField>
          </div>
          <FormField label={`参与人（已选 ${participantIds.length} 人）`}>
            <div className="flex max-h-40 flex-wrap gap-2 overflow-auto rounded-xl border border-line bg-surface p-3">
              {(peopleQuery.data ?? []).map((person) => {
                const selected = participantIds.includes(person.id);
                return (
                  <button
                    key={person.id}
                    type="button"
                    onClick={() => toggleParticipant(person.id)}
                    className={`rounded-control border px-3 py-1 text-[13px] transition ${
                      selected
                        ? 'border-primary bg-primary/10 font-medium text-primary'
                        : 'border-line bg-surface text-ink-2 hover:bg-muted'
                    }`}
                  >
                    {person.name}
                  </button>
                );
              })}
              {(peopleQuery.data ?? []).length === 0 && <p className="text-xs text-ink-3">暂无可选同事</p>}
            </div>
          </FormField>
          <FormField label="议程说明">
            <Textarea
              rows={3}
              placeholder="补充会议议题、准备资料或注意事项（可选）"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </FormField>
        </div>
      </FormDrawer>

      {/* 日程详情抽屉 */}
      <FormDrawer
        open={Boolean(selectedOccurrence)}
        title={detailQuery.data?.title ?? selectedOccurrence?.title ?? '日程详情'}
        description={
          selectedOccurrence
            ? `${formatDateTime(selectedOccurrence.occurrenceStart)} ~ ${formatDateTime(selectedOccurrence.occurrenceEnd)}`
            : undefined
        }
        width="md"
        onClose={() => setSelectedOccurrence(null)}
        footer={
          selectedOccurrence ? (
            <div className="flex w-full items-center justify-between">
              {selectedOccurrence.completed ? (
                <StatusTag tone="success" label="已完成" />
              ) : (
                <Button
                  disabled={completeMutation.isPending}
                  onClick={() => completeMutation.mutate(selectedOccurrence)}
                >
                  <CheckCircle2 className="h-4 w-4" /> 标记完成
                </Button>
              )}
              <Button variant="outline" onClick={() => setSelectedOccurrence(null)}>
                关闭
              </Button>
            </div>
          ) : undefined
        }
      >
        {detailQuery.data && (
          <div className="space-y-4">
            <div className="space-y-3 rounded-xl border border-line bg-muted/45 p-4 text-sm text-ink">
              {detailQuery.data.location && (
                <p className="flex items-center gap-2">
                  <MapPin className="h-4 w-4 shrink-0 text-ink-3" />
                  <span>{detailQuery.data.location}</span>
                </p>
              )}
              <p className="flex items-center gap-2">
                <Clock className="h-4 w-4 shrink-0 text-ink-3" />
                <span>
                  {detailQuery.data.reminderMinutes === null
                    ? '不提醒'
                    : detailQuery.data.reminderMinutes === 0
                      ? '开始时提醒'
                      : `会前 ${detailQuery.data.reminderMinutes} 分钟提醒`}
                </span>
              </p>
              <p className="flex items-center gap-2">
                <Repeat className="h-4 w-4 shrink-0 text-ink-3" />
                <span>{formatRecurrence(detailQuery.data.recurrenceRule)}</span>
              </p>
              <p className="flex items-start gap-2">
                <Users className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                <span>
                  参与人：{detailQuery.data.participants.map((p) => p.name).join('、') || '仅组织者'}
                </span>
              </p>
            </div>

            <div className="space-y-1.5">
              <p className="text-[13px] font-medium text-ink-2">日程说明</p>
              <div className="whitespace-pre-wrap rounded-xl border border-line bg-surface p-4 text-sm leading-relaxed text-ink">
                {detailQuery.data.description || '暂无补充说明'}
              </div>
            </div>
          </div>
        )}
      </FormDrawer>
    </div>
  );
}

function OccurrenceCard({
  item,
  onSelect,
  onComplete,
}: {
  item: ScheduleOccurrence;
  onSelect: () => void;
  onComplete: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-4 transition hover:border-primary/40">
      <div className="min-w-0 flex-1 space-y-1">
        <button
          type="button"
          className="text-left text-sm font-medium text-ink hover:text-primary"
          onClick={onSelect}
        >
          <span className="num mr-2 text-ink-3">
            {formatTime(item.occurrenceStart)} - {formatTime(item.occurrenceEnd)}
          </span>
          {item.title}
        </button>
        <div className="flex flex-wrap items-center gap-3 text-xs text-ink-3">
          {item.location && <span>{item.location}</span>}
          <span>组织者：{item.organizerName ?? '—'}</span>
          <span>参与 {item.participants.length} 人</span>
          {item.recurrenceRule && <span>{formatRecurrence(item.recurrenceRule)}</span>}
        </div>
      </div>
      {item.completed ? (
        <StatusTag tone="success" label="已完成" />
      ) : (
        <Button size="sm" variant="outline" onClick={onComplete}>
          标记完成
        </Button>
      )}
    </div>
  );
}
