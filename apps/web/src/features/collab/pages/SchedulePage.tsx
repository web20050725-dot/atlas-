import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock, MapPin, Repeat, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { collabApi, type ScheduleOccurrence } from '@/features/collab/api';
import { orgApi } from '@/features/org/api';
import { queryKeys } from '@/lib/query';

const inputClass =
  'w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-slate-400';

type ViewMode = 'month' | 'week' | 'day';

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
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const defaultStart = useMemo(() => {
    const date = new Date();
    date.setMinutes(0, 0, 0);
    date.setHours(date.getHours() + 1);
    return date;
  }, []);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [location, setLocation] = useState('');
  const [startAt, setStartAt] = useState(toLocalInput(defaultStart));
  const [endAt, setEndAt] = useState(toLocalInput(new Date(defaultStart.getTime() + 3_600_000)));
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
    queryKey: queryKeys.collab.schedule(selectedId ?? ''),
    queryFn: () => collabApi.scheduleDetail(selectedId!),
    enabled: Boolean(selectedId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.collab.all });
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
      setTitle('');
      setDescription('');
      setLocation('');
      setParticipantIds([]);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const completeMutation = useMutation({
    mutationFn: (item: ScheduleOccurrence) => collabApi.completeSchedule(item.scheduleId, item.occurrenceStart),
    onSuccess: (result) => {
      toast.success(result.alreadyCompleted ? '该日程已完成' : '已标记完成');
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

  const titleText =
    view === 'month'
      ? `${range.start.getFullYear()} 年 ${range.start.getMonth() + 1} 月`
      : view === 'week'
        ? `${range.start.toLocaleDateString('zh-CN')} 当周`
        : anchor.toLocaleDateString('zh-CN');
  const todayKey = dateKey(new Date());

  return (
    <div className="space-y-5">
      <PageHeader
        title="日程"
        description="支持重复规则、参与人共享、完成标记与会前提醒（worker 每 15 分钟扫描提前提醒）。"
      />

      <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2">
                <CalendarDays className="h-4 w-4" /> {titleText}
              </CardTitle>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => move(-1)}>
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setAnchor(new Date())}>
                  今天
                </Button>
                <Button size="sm" variant="ghost" onClick={() => move(1)}>
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <div className="flex gap-1">
                  {(['month', 'week', 'day'] as const).map((mode) => (
                    <Button key={mode} size="sm" variant={view === mode ? 'primary' : 'ghost'} onClick={() => setView(mode)}>
                      {mode === 'month' ? '月' : mode === 'week' ? '周' : '日'}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {view === 'day' ? (
              <div className="space-y-2">
                {(occurrencesByDay.get(dateKey(range.start)) ?? []).map((item) => (
                  <OccurrenceCard
                    key={`${item.scheduleId}-${item.occurrenceStart}`}
                    item={item}
                    onSelect={() => setSelectedId(item.scheduleId)}
                    onComplete={() => completeMutation.mutate(item)}
                  />
                ))}
                {(occurrencesByDay.get(dateKey(range.start)) ?? []).length === 0 && (
                  <p className="text-sm text-ink-3">当日暂无日程</p>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-7 gap-1 text-xs">
                {['一', '二', '三', '四', '五', '六', '日'].map((weekday) => (
                  <div key={weekday} className="py-1 text-center font-medium text-ink-3">
                    周{weekday}
                  </div>
                ))}
                {range.days.map((day) => {
                  const key = dateKey(day);
                  const items = occurrencesByDay.get(key) ?? [];
                  const isOutside = view === 'month' && day.getMonth() !== anchor.getMonth();
                  return (
                    <div
                      key={key}
                      className={`min-h-[92px] rounded-control border border-line p-1 ${
                        key === todayKey ? 'border-slate-400 bg-slate-50' : isOutside ? 'bg-muted opacity-60' : 'bg-white'
                      }`}
                    >
                      <p className="mb-1 text-right text-[11px] text-ink-3">{day.getDate()}</p>
                      <div className="space-y-1">
                        {items.slice(0, 4).map((item) => (
                          <button
                            key={`${item.scheduleId}-${item.occurrenceStart}`}
                            type="button"
                            onClick={() => setSelectedId(item.scheduleId)}
                            className={`block w-full truncate rounded px-1 py-0.5 text-left text-[11px] ${
                              item.completed ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-ink'
                            }`}
                            title={`${formatTime(item.occurrenceStart)} ${item.title}`}
                          >
                            {formatTime(item.occurrenceStart)} {item.title}
                          </button>
                        ))}
                        {items.length > 4 && <p className="text-[11px] text-ink-3">+{items.length - 4} 项</p>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">新建议程</CardTitle>
              <CardDescription>创建后自动加入参与人并共享可见。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <input className={inputClass} placeholder="日程标题" value={title} onChange={(e) => setTitle(e.target.value)} />
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1 text-xs text-ink-2">
                  开始
                  <input type="datetime-local" className={inputClass} value={startAt} onChange={(e) => setStartAt(e.target.value)} />
                </label>
                <label className="space-y-1 text-xs text-ink-2">
                  结束
                  <input type="datetime-local" className={inputClass} value={endAt} onChange={(e) => setEndAt(e.target.value)} />
                </label>
              </div>
              <input className={inputClass} placeholder="地点（可选）" value={location} onChange={(e) => setLocation(e.target.value)} />
              <textarea
                className={`${inputClass} min-h-[54px]`}
                placeholder="描述（可选）"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
              <div className="grid grid-cols-2 gap-2">
                <select className={inputClass} value={recurrenceRule} onChange={(e) => setRecurrenceRule(e.target.value)}>
                  <option value="">不重复</option>
                  <option value="FREQ=DAILY">每天重复</option>
                  <option value="FREQ=WEEKLY">每周重复</option>
                  <option value="FREQ=WEEKLY;BYDAY=MO,WE,FR">每周一三五</option>
                  <option value="FREQ=MONTHLY">每月重复</option>
                </select>
                <select className={inputClass} value={reminder} onChange={(e) => setReminder(e.target.value)}>
                  <option value="15">会前 15 分钟提醒</option>
                  <option value="60">会前 1 小时提醒</option>
                  <option value="0">开始时提醒</option>
                  <option value="off">不提醒</option>
                </select>
              </div>
              <label className="flex items-center gap-2 text-xs text-ink-2">
                <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> 全天日程
              </label>
              <div>
                <p className="mb-1 flex items-center gap-1 text-xs font-medium text-ink-2">
                  <Users className="h-3.5 w-3.5" /> 参与人（已选 {participantIds.length}）
                </p>
                <div className="max-h-28 space-y-1 overflow-auto rounded-control border border-line p-2">
                  {(peopleQuery.data ?? []).map((person) => (
                    <label key={person.id} className="flex items-center gap-2 text-xs text-ink">
                      <input
                        type="checkbox"
                        checked={participantIds.includes(person.id)}
                        onChange={() => toggleParticipant(person.id)}
                      />
                      {person.name}
                    </label>
                  ))}
                </div>
              </div>
              <Button
                className="w-full"
                disabled={createMutation.isPending || !title.trim() || !startAt || !endAt}
                onClick={() => createMutation.mutate()}
              >
                创建日程
              </Button>
            </CardContent>
          </Card>

          {selectedId && detailQuery.data && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  {detailQuery.data.title}
                  {detailQuery.data.recurrenceRule && <Repeat className="h-3.5 w-3.5 text-ink-3" />}
                </CardTitle>
                <CardDescription>
                  {formatDateTime(detailQuery.data.startAt)} ~ {formatDateTime(detailQuery.data.endAt)}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-xs text-ink-2">
                {detailQuery.data.location && (
                  <p className="flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5" /> {detailQuery.data.location}
                  </p>
                )}
                <p className="flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5" />
                  {detailQuery.data.reminderMinutes === null
                    ? '不提醒'
                    : `会前 ${detailQuery.data.reminderMinutes} 分钟提醒`}
                  {detailQuery.data.recurrenceRule ? ` · ${detailQuery.data.recurrenceRule}` : ''}
                </p>
                {detailQuery.data.description && <p className="whitespace-pre-wrap">{detailQuery.data.description}</p>}
                <p>参与人：{detailQuery.data.participants.map((p) => p.name).join('、') || '仅组织者'}</p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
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
    <div className="rounded-control border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className="text-left text-sm font-medium text-ink hover:underline" onClick={onSelect}>
          {formatTime(item.occurrenceStart)} - {formatTime(item.occurrenceEnd)} {item.title}
        </button>
        {item.completed ? (
          <span className="inline-flex items-center gap-1 text-xs text-emerald-600">
            <CheckCircle2 className="h-3.5 w-3.5" /> 已完成
          </span>
        ) : (
          <Button size="sm" variant="ghost" onClick={onComplete}>
            标记完成
          </Button>
        )}
      </div>
      {item.location && <p className="mt-1 text-xs text-ink-3">{item.location}</p>}
      <p className="mt-1 text-xs text-ink-3">
        组织者 {item.organizerName ?? '—'} · 参与 {item.participants.length} 人
      </p>
    </div>
  );
}