import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, Pencil, ShieldCheck, Upload, UserPlus } from 'lucide-react';
import {
  Button,
  DataTable,
  FilterBar,
  FormDrawer,
  FormField,
  Input,
  PageHeader,
  Select,
  StatusTag,
  Textarea,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
} from '@atlas/ui-web';
import { orgApi } from '@/features/org/api';
import { queryKeys } from '@/lib/query';
import type { Person } from '@/types/domain';

const sampleCsv = `工号,姓名,手机号,组织,岗位
A1011,陈立,13800138011,制造一部,工艺工程师
A1012,孙悦,13900139012,财务部,成本会计`;

interface ParsedImportRow {
  empNo: string;
  name: string;
  mobile: string;
  orgName: string;
  position: string;
}

const PAGE_SIZE = 10;

export default function PeoplePage() {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<FilterValues>({ keyword: '', orgName: '', status: '' });
  const [page, setPage] = useState(1);

  /* 批量导入状态 */
  const [importOpen, setImportOpen] = useState(false);
  const [csv, setCsv] = useState(sampleCsv);
  const [preview, setPreview] = useState<{ rows: ParsedImportRow[]; errors: string[] } | null>(null);

  /* 新增员工抽屉状态 */
  const [addOpen, setAddOpen] = useState(false);
  const [addName, setAddName] = useState('');
  const [addUsername, setAddUsername] = useState('');
  const [addEmpNo, setAddEmpNo] = useState('');
  const [addMobile, setAddMobile] = useState('');
  const [addPassword, setAddPassword] = useState('Atlas@202612');
  const [addOrgId, setAddOrgId] = useState('');
  const [addRoleIds, setAddRoleIds] = useState<string[]>([]);

  /* 编辑员工与授角抽屉状态 */
  const [editingPerson, setEditingPerson] = useState<Person | null>(null);
  const [editName, setEditName] = useState('');
  const [editMobile, setEditMobile] = useState('');
  const [editEmpNo, setEditEmpNo] = useState('');
  const [editOrgId, setEditOrgId] = useState('');
  const [editStatus, setEditStatus] = useState<'active' | 'disabled'>('active');
  const [grantRoleId, setGrantRoleId] = useState('');

  const people = useQuery({
    queryKey: queryKeys.org.people({ keyword: filters.keyword || undefined }),
    queryFn: () => orgApi.people({ keyword: filters.keyword || undefined }),
  });
  const units = useQuery({ queryKey: queryKeys.org.units, queryFn: orgApi.units });
  const roles = useQuery({ queryKey: queryKeys.org.roles, queryFn: orgApi.roles });

  const openAddDrawer = () => {
    setAddName('');
    setAddUsername(`user_${Date.now().toString(36).slice(-4)}`);
    setAddEmpNo(`A${String((people.data?.length ?? 0) + 1001)}`);
    setAddMobile('');
    setAddPassword('Atlas@202612');
    setAddOrgId(units.data?.[0]?.id ?? '');
    setAddRoleIds([]);
    setAddOpen(true);
  };

  const openEditDrawer = (person: Person) => {
    setEditingPerson(person);
    setEditName(person.name);
    setEditMobile(person.mobile === '—' ? '' : person.mobile);
    setEditEmpNo(person.employeeNo === '—' ? '' : person.employeeNo);
    const matchedOrg = (units.data ?? []).find((u) => u.name === person.orgUnitName);
    setEditOrgId(matchedOrg?.id ?? units.data?.[0]?.id ?? '');
    setEditStatus(person.status === 'ACTIVE' ? 'active' : 'disabled');
    setGrantRoleId('');
  };

  const createUserMutation = useMutation({
    mutationFn: () => {
      if (!addName.trim()) throw new Error('请输入员工姓名');
      if (!/^[A-Za-z][A-Za-z0-9_.-]{2,63}$/.test(addUsername.trim())) {
        throw new Error('登录账号需以字母开头，至少 3 位（仅含字母、数字或下划线）');
      }
      if (addMobile.trim() && !/^1\d{10}$/.test(addMobile.trim())) {
        throw new Error('手机号格式有误，请输入 11 位手机号码');
      }
      if (addPassword.length < 10) {
        throw new Error('初始密码至少 10 位，确保账号安全');
      }
      const orgUnitId = addOrgId || units.data?.[0]?.id;
      if (!orgUnitId) throw new Error('请先选择所属组织/部门');
      return orgApi.createUser({
        username: addUsername.trim(),
        name: addName.trim(),
        ...(addMobile.trim() ? { phone: addMobile.trim() } : {}),
        ...(addEmpNo.trim() ? { employeeNo: addEmpNo.trim() } : {}),
        password: addPassword,
        employments: [{ orgUnitId, isPrimary: true }],
        ...(addRoleIds.length > 0 ? { roleIds: addRoleIds } : {}),
      });
    },
    onSuccess: () => {
      toast.success(`已添加员工「${addName.trim()}」`);
      setAddOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['org', 'people'] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.org.roles });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : '添加失败，请检查填写内容'),
  });

  const updateUserMutation = useMutation({
    mutationFn: async () => {
      if (!editingPerson) return;
      if (!editName.trim()) throw new Error('员工姓名不能为空');
      if (editMobile.trim() && !/^1\d{10}$/.test(editMobile.trim())) {
        throw new Error('手机号格式有误，请输入 11 位手机号码');
      }
      await orgApi.updateUser(editingPerson.id, {
        name: editName.trim(),
        ...(editMobile.trim() ? { phone: editMobile.trim() } : {}),
        ...(editEmpNo.trim() ? { employeeNo: editEmpNo.trim() } : {}),
        status: editStatus,
      });
      if (editOrgId) {
        await orgApi.replaceEmployments(editingPerson.id, [{ orgUnitId: editOrgId, isPrimary: true }]);
      }
      if (grantRoleId) {
        await orgApi.grantRoleToUser(grantRoleId, editingPerson.id);
      }
    },
    onSuccess: () => {
      toast.success(`已更新「${editName.trim()}」的任职与角色信息`);
      setEditingPerson(null);
      void queryClient.invalidateQueries({ queryKey: ['org', 'people'] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.org.roles });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : '更新失败，请稍后重试'),
  });

  /* 真实调用 createUser 执行批量导入，告别假提示 */
  const batchImportMutation = useMutation({
    mutationFn: async (rows: ParsedImportRow[]) => {
      const unitList = units.data ?? [];
      const fallbackOrgId = unitList[0]?.id ?? '';
      let succeeded = 0;
      const failed: string[] = [];
      for (const row of rows) {
        const matchedOrg = unitList.find((u) => u.name === row.orgName)?.id ?? fallbackOrgId;
        const username = `u_${row.empNo.toLowerCase().replace(/[^a-z0-9]/g, '')}_${Date.now().toString(36).slice(-3)}`;
        try {
          await orgApi.createUser({
            username,
            name: row.name,
            phone: row.mobile,
            employeeNo: row.empNo,
            password: 'Atlas@202612',
            employments: matchedOrg ? [{ orgUnitId: matchedOrg, isPrimary: true }] : [],
          });
          succeeded += 1;
        } catch (err) {
          failed.push(`${row.name}（${err instanceof Error ? err.message : '创建失败'}）`);
        }
      }
      return { succeeded, failed };
    },
    onSuccess: ({ succeeded, failed }) => {
      if (failed.length === 0) {
        toast.success(`批量导入完成：成功创建 ${succeeded} 位员工账号`);
      } else {
        toast.warning(`导入成功 ${succeeded} 位，失败 ${failed.length} 位：${failed.slice(0, 2).join('；')}`);
      }
      setImportOpen(false);
      setPreview(null);
      void queryClient.invalidateQueries({ queryKey: ['org', 'people'] });
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : '批量导入失败'),
  });

  const filteredPeople = useMemo(() => {
    return (people.data ?? []).filter((p) => {
      if (filters.orgName && p.orgUnitName !== filters.orgName) return false;
      if (filters.status && p.status !== filters.status) return false;
      return true;
    });
  }, [people.data, filters.orgName, filters.status]);

  const pagedPeople = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filteredPeople.slice(start, start + PAGE_SIZE);
  }, [filteredPeople, page]);

  const filterFields: FilterField[] = useMemo(
    () => [
      { key: 'keyword', label: '搜索人员', placeholder: '搜索姓名、工号或手机号…' },
      {
        key: 'orgName',
        label: '所属组织',
        type: 'select',
        options: (units.data ?? []).map((u) => ({ value: u.name, label: u.name })),
      },
      {
        key: 'status',
        label: '账号状态',
        type: 'select',
        options: [
          { value: 'ACTIVE', label: '在职' },
          { value: 'INACTIVE', label: '停用' },
        ],
      },
    ],
    [units.data],
  );

  const columns: DataTableColumn<Person>[] = [
    {
      accessorKey: 'employeeNo',
      header: '工号',
      cell: ({ row }) => <span className="num text-xs text-ink-2">{row.original.employeeNo}</span>,
    },
    {
      accessorKey: 'name',
      header: '姓名',
      cell: ({ row }) => <span className="font-medium text-ink">{row.original.name}</span>,
    },
    {
      accessorKey: 'mobile',
      header: '手机号',
      cell: ({ row }) => <span className="num text-ink-2">{row.original.mobile}</span>,
    },
    { accessorKey: 'orgUnitName', header: '所属组织' },
    {
      id: 'roles',
      header: '岗位 / 角色',
      cell: ({ row }) => (
        <div className="flex flex-wrap items-center gap-1">
          {row.original.roleNames?.length ? (
            row.original.roleNames.map((name) => <StatusTag key={name} tone="info" label={name} />)
          ) : (
            <span className="text-ink-2">{row.original.positionName}</span>
          )}
        </div>
      ),
    },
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
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <Button size="sm" variant="ghost" onClick={() => openEditDrawer(row.original)}>
          <Pencil className="h-3.5 w-3.5" /> 编辑 / 授角
        </Button>
      ),
    },
  ];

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
    const rows: ParsedImportRow[] = [];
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
      const [empNo = '', name = '', mobile = '', orgName = '', position = ''] = cells;
      if (!empNo) errors.push(`第 ${rowNo} 行缺少工号`);
      else if (seenNos.has(empNo)) errors.push(`第 ${rowNo} 行工号「${empNo}」与前面重复`);
      else seenNos.add(empNo);
      if (!name) errors.push(`第 ${rowNo} 行缺少员工姓名`);
      if (!/^1\d{10}$/.test(mobile)) {
        errors.push(`第 ${rowNo} 行手机号「${mobile || '空'}」格式有误，请输入 11 位手机号码`);
      }
      if (!orgName) errors.push(`第 ${rowNo} 行缺少所属部门/组织`);
      if (!position) errors.push(`第 ${rowNo} 行缺少岗位名称`);
      rows.push({ empNo, name, mobile, orgName, position });
    });
    setPreview({ rows, errors });
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="人员与任职"
        description="维护员工工号、所属部门、岗位与审批角色；支持单个添加授角或 CSV 校验导入。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={downloadTemplate}>
              <Download className="h-4 w-4" /> 下载模板
            </Button>
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <Upload className="h-4 w-4" /> 批量导入
            </Button>
            <Button onClick={openAddDrawer}>
              <UserPlus className="h-4 w-4" /> 新增员工
            </Button>
          </div>
        }
      />

      {/* 筛选栏回归表格正上方 */}
      <FilterBar
        fields={filterFields}
        value={filters}
        onChange={(next) => {
          setFilters(next);
          setPage(1);
        }}
        onReset={() => {
          setFilters({ keyword: '', orgName: '', status: '' });
          setPage(1);
        }}
      />

      <DataTable
        columns={columns}
        data={pagedPeople}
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
        emptyDescription="可调整筛选条件或点击右上角「新增员工」。"
        pagination={{
          page,
          pageSize: PAGE_SIZE,
          total: filteredPeople.length,
          onPageChange: setPage,
        }}
      />

      {/* 新增员工抽屉 */}
      <FormDrawer
        open={addOpen}
        title="新增员工与分配角色"
        description="创建员工账号、指定所属部门/车间，并一步授予审批或业务角色。"
        onClose={() => setAddOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setAddOpen(false)}>
              取消
            </Button>
            <Button disabled={createUserMutation.isPending} onClick={() => createUserMutation.mutate()}>
              {createUserMutation.isPending ? '正在保存…' : '确认添加'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="员工姓名" required>
            <Input
              aria-label="新增员工姓名"
              value={addName}
              onChange={(e) => setAddName(e.target.value)}
              placeholder="例如：王明"
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="登录账号" required>
              <Input
                aria-label="新增登录账号"
                className="num"
                value={addUsername}
                onChange={(e) => setAddUsername(e.target.value)}
              />
            </FormField>
            <FormField label="工号">
              <Input
                aria-label="新增工号"
                className="num"
                value={addEmpNo}
                onChange={(e) => setAddEmpNo(e.target.value)}
              />
            </FormField>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="手机号">
              <Input
                aria-label="新增手机号"
                className="num"
                value={addMobile}
                onChange={(e) => setAddMobile(e.target.value)}
                placeholder="11 位手机号"
              />
            </FormField>
            <FormField label="初始密码" required hint="至少 10 位">
              <Input
                aria-label="初始密码"
                className="num"
                value={addPassword}
                onChange={(e) => setAddPassword(e.target.value)}
              />
            </FormField>
          </div>
          <FormField label="所属组织 / 车间" required>
            <Select aria-label="所属组织" value={addOrgId} onChange={(e) => setAddOrgId(e.target.value)}>
              {(units.data ?? []).map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.name}
                </option>
              ))}
            </Select>
          </FormField>
          <div className="space-y-2">
            <p className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
              <ShieldCheck className="h-4 w-4 text-primary" /> 分配角色（可多选）
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {(roles.data ?? []).map((role) => {
                const checked = addRoleIds.includes(role.id);
                return (
                  <button
                    key={role.id}
                    type="button"
                    onClick={() =>
                      setAddRoleIds((prev) =>
                        checked ? prev.filter((id) => id !== role.id) : [...prev, role.id],
                      )
                    }
                    className={`rounded-control border px-3 py-2 text-left text-[13px] transition ${
                      checked
                        ? 'border-primary bg-primary/10 font-medium text-primary'
                        : 'border-line bg-surface text-ink hover:bg-muted'
                    }`}
                  >
                    {role.name}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </FormDrawer>

      {/* 编辑员工与授角抽屉 */}
      <FormDrawer
        open={Boolean(editingPerson)}
        title={`编辑员工 · ${editingPerson?.name ?? ''}`}
        description="修改基本信息、调换所属组织，或为其追加授予审批与业务角色。"
        onClose={() => setEditingPerson(null)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setEditingPerson(null)}>
              取消
            </Button>
            <Button disabled={updateUserMutation.isPending} onClick={() => updateUserMutation.mutate()}>
              {updateUserMutation.isPending ? '正在保存…' : '保存修改'}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="姓名" required>
            <Input
              aria-label="编辑员工姓名"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="工号">
              <Input
                aria-label="编辑工号"
                className="num"
                value={editEmpNo}
                onChange={(e) => setEditEmpNo(e.target.value)}
              />
            </FormField>
            <FormField label="手机号">
              <Input
                aria-label="编辑手机号"
                className="num"
                value={editMobile}
                onChange={(e) => setEditMobile(e.target.value)}
              />
            </FormField>
          </div>
          <FormField label="所属组织 / 车间">
            <Select aria-label="调整所属组织" value={editOrgId} onChange={(e) => setEditOrgId(e.target.value)}>
              {(units.data ?? []).map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="账号状态">
            <Select
              aria-label="账号状态"
              value={editStatus}
              onChange={(e) => setEditStatus(e.target.value as 'active' | 'disabled')}
            >
              <option value="active">在职（启用）</option>
              <option value="disabled">停用</option>
            </Select>
          </FormField>
          <div className="space-y-2 rounded-xl border border-line bg-muted/45 p-3.5">
            <p className="text-[13px] font-medium text-ink">当前已拥有角色</p>
            <div className="flex flex-wrap gap-1.5">
              {(editingPerson?.roleNames ?? []).length > 0 ? (
                editingPerson?.roleNames.map((name) => <StatusTag key={name} tone="info" label={name} />)
              ) : (
                <span className="text-xs text-ink-3">暂未分配角色</span>
              )}
            </div>
          </div>
          <FormField label="追加授予角色（可选）">
            <Select aria-label="授予角色" value={grantRoleId} onChange={(e) => setGrantRoleId(e.target.value)}>
              <option value="">不新增角色</option>
              {(roles.data ?? []).map((role) => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </Select>
          </FormField>
        </div>
      </FormDrawer>

      {/* 批量导入抽屉 */}
      <FormDrawer
        open={importOpen}
        title="批量导入人员"
        description="粘贴从表格复制的 CSV 内容后先点「校验预览」，全部无误后再提交创建。"
        onClose={() => setImportOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setImportOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!preview || preview.errors.length > 0 || batchImportMutation.isPending}
              onClick={() => {
                if (preview) batchImportMutation.mutate(preview.rows);
              }}
            >
              {batchImportMutation.isPending ? '正在导入…' : `确认导入（${preview?.rows.length ?? 0} 人）`}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <FormField label="CSV 导入内容" hint="列顺序：工号,姓名,手机号,组织,岗位（初始密码默认 Atlas@202612）">
            <Textarea
              aria-label="CSV 内容"
              className="num leading-6"
              value={csv}
              onChange={(e) => {
                setCsv(e.target.value);
                setPreview(null);
              }}
              rows={9}
            />
          </FormField>
          <Button variant="outline" onClick={validateImport}>
            校验预览
          </Button>
          {preview ? (
            <div className="space-y-1.5 rounded-xl border border-line bg-muted/45 p-3.5 text-xs">
              <p className="font-medium text-ink">
                共解析 <span className="num">{preview.rows.length}</span> 位员工
              </p>
              {preview.errors.length ? (
                preview.errors.map((error) => (
                  <p key={error} className="text-danger">
                    {error}
                  </p>
                ))
              ) : (
                <p className="text-success">全部格式校验通过，点击右下角即可批量创建账号。</p>
              )}
            </div>
          ) : null}
        </div>
      </FormDrawer>
    </div>
  );
}
