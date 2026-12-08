import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import type { AuthContext } from '../auth/auth.types';

interface CountRow {
  value: number;
  [key: string]: unknown;
}

@Injectable()
export class DashboardService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async summary(auth: AuthContext) {
    const tenantId = auth.tenant.id;
    const userId = auth.currentUser.id;
    const [pending, today, doneWeek, recordsWeek, users, todos, activities, channel, categories] =
      await Promise.all([
        this.count(sql`
          select count(*)::int as value from flow_tasks
          where tenant_id = ${tenantId} and assignee_id = ${userId}
            and status = 'pending' and task_type in ('approve', 'handle')
        `),
        this.count(sql`
          select count(*)::int as value from flow_tasks
          where tenant_id = ${tenantId} and assignee_id = ${userId}
            and status = 'pending' and task_type in ('approve', 'handle')
            and created_at >= current_date
        `),
        this.count(sql`
          select count(*)::int as value from flow_tasks
          where tenant_id = ${tenantId} and assignee_id = ${userId}
            and status in ('done', 'transferred', 'skipped')
            and task_type in ('approve', 'handle')
            and done_at >= date_trunc('week', now())
        `),
        this.count(sql`
          select count(*)::int as value from records
          where tenant_id = ${tenantId} and deleted_at is null
            and created_at >= date_trunc('week', now())
        `),
        this.count(sql`
          select count(*)::int as value from users
          where tenant_id = ${tenantId} and status = 'active' and is_service_account = false
        `),
        this.todos(tenantId, userId),
        this.activities(tenantId),
        this.channelBinding(tenantId),
        this.categories(tenantId),
      ]);

    const weekly = await this.weekly(tenantId, userId);

    return {
      metrics: [
        {
          key: 'pending',
          label: '待我审批',
          value: pending,
          hint: `${today} 条今日新增`,
          trend: 0,
        },
        { key: 'today', label: '今日待办', value: today, hint: '当天进入待办池', trend: 0 },
        { key: 'done', label: '本周已办', value: doneWeek, hint: '流程与办理任务', trend: 0 },
        {
          key: 'records',
          label: '本周新增记录',
          value: recordsWeek,
          hint: '业务记录总量',
          trend: 0,
        },
      ],
      weekly,
      categories,
      todos,
      activities,
      channelBinding: channel,
      activeUsers: users,
    };
  }

  private async count(query: ReturnType<typeof sql>): Promise<number> {
    const result = await this.db.execute<CountRow>(query);
    return Number(result.rows[0]?.value ?? 0);
  }

  private async todos(tenantId: string, userId: string) {
    const result = await this.db.execute<{
      id: string;
      title: string | null;
      serial_no: string | null;
      object_code: string;
      node_name: string;
      created_at: Date;
      applicant_name: string | null;
      org_name: string | null;
    }>(sql`
      select t.id, r.title, r.serial_no, i.object_code, t.node_name, t.created_at,
             u.name as applicant_name, o.name as org_name
      from flow_tasks t
      join flow_instances i on i.id = t.instance_id
      join records r on r.id = t.record_id
      left join users u on u.id = r.owner_user_id
      left join org_units o on o.id = r.owner_org_id
      where t.tenant_id = ${tenantId} and t.assignee_id = ${userId}
        and t.status = 'pending' and t.task_type in ('approve', 'handle')
      order by t.created_at desc
      limit 5
    `);
    return result.rows.map((row) => ({
      id: row.id,
      code: row.serial_no ?? row.id.slice(0, 8),
      title: row.title ?? row.node_name,
      objectCode: row.object_code,
      applicantName: row.applicant_name ?? '',
      orgUnitName: row.org_name ?? '',
      status: 'PENDING' as const,
      currentNode: row.node_name,
      createdAt: new Date(row.created_at).toISOString(),
      urgency: 'normal' as const,
      fields: [],
      timeline: [],
    }));
  }

  private async activities(tenantId: string) {
    const result = await this.db.execute<{
      id: string;
      action: string;
      target_type: string | null;
      result: string;
      ts: Date;
      actor_name: string | null;
    }>(sql`
      select a.id, a.action, a.target_type, a.result, a.ts, u.name as actor_name
      from audit_logs a
      left join users u on u.id = a.user_id
      where a.tenant_id = ${tenantId}
      order by a.ts desc
      limit 5
    `);
    return result.rows.map((row) => ({
      id: row.id,
      title: row.action,
      description: row.target_type ? `${row.target_type} · ${row.result}` : row.result,
      actor: row.actor_name ?? '系统',
      at: new Date(row.ts).toISOString(),
      tone: row.result === 'ok' ? ('success' as const) : ('warning' as const),
    }));
  }

  private async channelBinding(tenantId: string) {
    const result = await this.db.execute<{
      channel_type: string;
      linked_at: Date | null;
      display_name: string | null;
    }>(sql`
      select channel_type, linked_at, display_name
      from channel_accounts
      where tenant_id = ${tenantId} and status = 'active'
      order by linked_at desc nulls last
      limit 1
    `);
    const row = result.rows[0];
    if (!row) return { bound: false, channel: '微信（OpenClaw）' };
    return {
      bound: true,
      channel: row.display_name ?? row.channel_type,
      boundAt: new Date(row.linked_at ?? Date.now()).toISOString(),
    };
  }

  private async categories(tenantId: string) {
    const result = await this.db.execute<{ name: string; value: number }>(sql`
      select coalesce(d.name, r.object_code) as name, count(*)::int as value
      from records r
      left join object_defs d on d.tenant_id = r.tenant_id and d.code = r.object_code
      where r.tenant_id = ${tenantId} and r.deleted_at is null
      group by coalesce(d.name, r.object_code)
      order by value desc
      limit 6
    `);
    return result.rows.map((row) => ({ name: row.name, value: Number(row.value) }));
  }

  private async weekly(tenantId: string, userId: string) {
    const labels: string[] = [];
    const submittedMap = new Map<string, number>();
    const approvedMap = new Map<string, number>();
    const now = new Date();
    const day = now.getDay() === 0 ? 7 : now.getDay();
    const monday = new Date(now);
    monday.setDate(now.getDate() - day + 1);
    monday.setHours(0, 0, 0, 0);
    const names = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    for (let index = 0; index < 7; index += 1) {
      const date = new Date(monday);
      date.setDate(monday.getDate() + index);
      const key = date.toISOString().slice(0, 10);
      labels.push(names[index] ?? key);
      submittedMap.set(key, 0);
      approvedMap.set(key, 0);
    }
    const [submittedRows, approvedRows] = await Promise.all([
      this.db.execute<{ day: string; value: number }>(sql`
        select to_char(created_at, 'YYYY-MM-DD') as day, count(*)::int as value
        from records
        where tenant_id = ${tenantId} and deleted_at is null
          and created_at >= ${monday.toISOString()}
        group by day
      `),
      this.db.execute<{ day: string; value: number }>(sql`
        select to_char(done_at, 'YYYY-MM-DD') as day, count(*)::int as value
        from flow_tasks
        where tenant_id = ${tenantId} and assignee_id = ${userId}
          and status in ('done', 'transferred', 'skipped')
          and done_at >= ${monday.toISOString()}
        group by day
      `),
    ]);
    for (const row of submittedRows.rows) submittedMap.set(row.day, Number(row.value));
    for (const row of approvedRows.rows) approvedMap.set(row.day, Number(row.value));
    return {
      labels,
      submitted: [...submittedMap.values()],
      approved: [...approvedMap.values()],
    };
  }
}
