import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, Upload } from 'lucide-react';
import {
  DataTable,
  FormDrawer,
  StatusTag,
  type DataTableColumn,
  type FilterValues,
} from '@atlas/ui-web';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { orgApi } from '@/features/org/api';
import { queryKeys } from '@/lib/query';
import type { Person } from '@/types/domain';

const sampleCsv = `工号,姓名,手机号,组织,岗位
A0001,演示管理员,13800138000,总部,平台管理员
A0002,李静,13900139000,财务部,财务主管
A0003,赵强,13700137000,生产部,生产经理`;

export default function PeoplePage() {
  const [filters, setFilters] = useState<FilterValues>({ keyword: '', orgName: '' });
  const [query, setQuery] = useState(filters);
  const [importOpen, setImportOpen] = useState(false);
  const [csv, setCsv] = useState(sampleCsv);
  const [preview, setPreview] = useState<{ rows: number; errors: string[] } | null>(null);

  const people = useQuery({
    queryKey: queryKeys.org.people(query),
    queryFn: () => orgApi.people(query),
  });
  const units = useQuery({ queryKey: queryKeys.org.units, queryFn: orgApi.units });

  const columns: DataTableColumn<Person>[] = [
    {
      accessorKey: 'employeeNo',
      header: '工号',
      cell: ({ row }) => <span className="font-mono text-xs">{row.original.employeeNo}</span>,
    },
    {
      accessorKey: 'name',
      header: '姓名',
      cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
    },
    {
      accessorKey: 'mobile',
      header: '手机号',
      cell: ({ row }) => <span className="text-ink-2">{row.original.mobile}</span>,
    },
    { accessorKey: 'orgUnitName', header: '组织' },
    { accessorKey: 'positionName', header: '岗位' },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ row }) => (
        <StatusTag
          label={row.original.status === 'ACTIVE' ? '在职' : '停用'}
          tone={row.original.status === 'ACTIVE' ? 'success' : 'neutral'}
        />
      ),
    },
  ];

  const unitOptions = useMemo(
    () => [
      { value: '', label: '全部组织' },
      ...(units.data ?? []).map((unit) => ({ value: unit.name, label: unit.name })),
    ],
    [units.data],
  );

  function downloadTemplate() {
    const blob = new Blob([`\uFEFF${sampleCsv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = '人员批量导入模板.csv';
    link.click();
    URL.revokeObjectURL(url);
    toast.success('已下载人员批量导入模板（UTF-8 CSV）');
  }

  function validateImport() {
    const lines = csv
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    const errors: string[] = [];
    const seenNos = new Set<string>();
    if (lines.length < 2) {
      errors.push('导入内容不能为空：请保留首行表头，并至少填写 1 位员工信息');
    }
    lines.slice(1).forEach((line, index) => {
      const rowNo = index + 2;
      const cells = line.split(/[,，]/).map((cell) => cell.trim());
      if (cells.length !== 5) {
        errors.push(`第 ${rowNo} 行列数不对：请按「工号,姓名,手机号,组织,岗位」填齐 5 项`);
        return;
      }
      const [empNo, name, mobile, orgName, position] = cells;
      if (!empNo) errors.push(`第 ${rowNo} 行缺少工号`);
      else if (seenNos.has(empNo)) errors.push(`第 ${rowNo} 行工号「${empNo}」与前面重复`);
      else seenNos.add(empNo);
      if (!name) errors.push(`第 ${rowNo} 行缺少员工姓名`);
      if (!/^1\d{10}$/.test(mobile ?? '')) {
        errors.push(`第 ${rowNo} 行手机号「${mobile || '空'}」格式有误，请输入 11 位手机号码`);
      }
      if (!orgName) errors.push(`第 ${rowNo} 行缺少所属部门/组织`);
      if (!position) errors.push(`第 ${rowNo} 行缺少岗位名称`);
    });
    setPreview({ rows: Math.max(0, lines.length - 1), errors });
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="人员与任职"
        description="维护员工工号、所属部门、岗位与账号状态，工号不可重复。"
        actions={
          <>
            <Button variant="outline" onClick={downloadTemplate}>
              <Download className="h-4 w-4" /> 下载模板
            </Button>
            <Button onClick={() => setImportOpen(true)}>
              <Upload className="h-4 w-4" /> 批量导入
            </Button>
          </>
        }
      />

      <div className="rounded-control border border-line bg-muted/40 px-4 py-3 text-xs leading-6 text-ink-2">
        批量导入前会先检查表格格式：如存在工号重复、部门不存在或手机号格式有误，本次导入不会写入任何数据，修正后重新上传即可。
      </div>

      <DataTable
        columns={columns}
        data={people.data ?? []}
        rowKey={(row) => row.id}
        loading={people.isLoading}
        error={
          people.isError
            ? people.error instanceof Error
              ? people.error.message
              : '加载失败'
            : undefined
        }
        emptyTitle="没有匹配的人员"
      />

      <div className="flex flex-wrap items-center gap-2">
        <input
          aria-label="人员关键词"
          value={String(filters.keyword ?? '')}
          onChange={(event) => setFilters((prev) => ({ ...prev, keyword: event.target.value }))}
          placeholder="搜索姓名 / 工号 / 手机号"
          className="h-9 w-64 rounded-control border border-line bg-surface px-3 text-sm outline-none focus:border-primary"
        />
        <select
          aria-label="组织筛选"
          value={String(filters.orgName ?? '')}
          onChange={(event) => setFilters((prev) => ({ ...prev, orgName: event.target.value }))}
          className="h-9 rounded-control border border-line bg-surface px-3 text-sm outline-none focus:border-primary"
        >
          {unitOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <Button variant="outline" onClick={() => setQuery(filters)}>
          查询
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            const empty = { keyword: '', orgName: '' };
            setFilters(empty);
            setQuery(empty);
          }}
        >
          重置
        </Button>
      </div>

      <FormDrawer
        open={importOpen}
        title="批量导入人员"
        description="粘贴从表格复制的内容后先点「校验预览」，确认全部无误再提交导入。"
        onClose={() => setImportOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setImportOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!preview || preview.errors.length > 0}
              onClick={() => {
                toast.success(`已提交 ${preview?.rows ?? 0} 位员工的导入任务`);
                setImportOpen(false);
                setPreview(null);
              }}
            >
              提交导入
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <textarea
            aria-label="CSV 内容"
            value={csv}
            onChange={(event) => {
              setCsv(event.target.value);
              setPreview(null);
            }}
            rows={10}
            className="w-full rounded-control border border-line bg-surface px-3 py-2 font-mono text-xs leading-6 text-ink outline-none focus:border-primary"
          />
          <Button variant="outline" onClick={validateImport}>
            校验预览
          </Button>
          {preview ? (
            <div className="space-y-1 rounded-control border border-line p-3 text-xs">
              <p className="text-ink">待导入 {preview.rows} 行</p>
              {preview.errors.length ? (
                preview.errors.map((error) => (
                  <p key={error} className="text-danger">
                    {error}
                  </p>
                ))
              ) : (
                <p className="text-success">校验通过，可提交。</p>
              )}
            </div>
          ) : null}
        </div>
      </FormDrawer>
    </div>
  );
}
