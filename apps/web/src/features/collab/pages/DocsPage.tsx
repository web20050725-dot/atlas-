import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Copy,
  Download,
  Eye,
  FileText,
  Folder,
  FolderPlus,
  Link2,
  Lock,
  Plus,
  Share2,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  Button,
  DataTable,
  FilterBar,
  FormDrawer,
  FormField,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusTag,
  Switch,
  type DataTableColumn,
  type FilterField,
  type FilterValues,
} from '@atlas/ui-web';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { collabApi, type DocDocumentItem, type DocFolderPermission } from '@/features/collab/api';
import { PreviewRenderer } from '@/features/collab/components/PreviewRenderer';
import { orgApi } from '@/features/org/api';
import { downloadFile } from '@/lib/http';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const DOC_FILTER_FIELDS: FilterField[] = [
  { key: 'keyword', label: '搜索文档', placeholder: '输入文档标题或文件名…' },
];

export default function DocsPage() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user) as
    | { permissions?: string[]; isConfigAdmin?: boolean }
    | null;
  const canCreateSpace = Boolean(user?.isConfigAdmin || user?.permissions?.includes('collab:doc:manage'));

  const [selectedSpaceId, setSelectedSpaceId] = useState<string>('');
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');
  const [selectedDocId, setSelectedDocId] = useState<string>('');
  const [filters, setFilters] = useState<FilterValues>({ keyword: '' });

  /* 弹窗与抽屉开关 */
  const [spaceModalOpen, setSpaceModalOpen] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [uploadDrawerOpen, setUploadDrawerOpen] = useState(false);
  const [permDrawerOpen, setPermDrawerOpen] = useState(false);

  const [spaceName, setSpaceName] = useState('');
  const [folderName, setFolderName] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [versionFile, setVersionFile] = useState<File | null>(null);
  const [versionNote, setVersionNote] = useState('');
  const [shareResult, setShareResult] = useState<{ id: string; shareUrl: string; expiresAt: string } | null>(null);
  const [permissions, setPermissions] = useState<DocFolderPermission[]>([]);
  const [permForm, setPermForm] = useState({
    subjectType: 'org_unit' as DocFolderPermission['subjectType'],
    subjectId: '',
    access: 'read' as 'read' | 'write',
    includeSubOrg: true,
  });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const versionInputRef = useRef<HTMLInputElement | null>(null);

  const treeQuery = useQuery({ queryKey: queryKeys.collab.docTree, queryFn: collabApi.docTree });
  const unitsQuery = useQuery({ queryKey: queryKeys.org.units, queryFn: orgApi.units });
  const peopleQuery = useQuery({ queryKey: queryKeys.org.people({ status: 'active' }), queryFn: () => orgApi.people() });

  const spaces = useMemo(() => treeQuery.data?.spaces ?? [], [treeQuery.data?.spaces]);
  const selectedSpace = useMemo(() => spaces.find((space) => space.id === selectedSpaceId), [spaces, selectedSpaceId]);

  useEffect(() => {
    if (!selectedSpaceId && spaces.length > 0) setSelectedSpaceId(spaces[0]?.id ?? '');
  }, [spaces, selectedSpaceId]);

  useEffect(() => {
    if (selectedSpace && !selectedSpace.folders.some((folder) => folder.id === selectedFolderId)) {
      setSelectedFolderId(selectedSpace.folders[0]?.id ?? '');
    }
  }, [selectedSpace, selectedFolderId]);

  const selectedFolder = useMemo(
    () => selectedSpace?.folders.find((folder) => folder.id === selectedFolderId),
    [selectedSpace, selectedFolderId],
  );
  useEffect(() => {
    setPermissions(selectedFolder?.permissions ?? []);
  }, [selectedFolder]);

  const docsQuery = useQuery({
    queryKey: queryKeys.collab.documents({ folderId: selectedFolderId }),
    queryFn: () => collabApi.documents({ folderId: selectedFolderId }),
    enabled: Boolean(selectedFolderId),
  });
  const previewQuery = useQuery({
    queryKey: queryKeys.collab.documentPreview(selectedDocId),
    queryFn: () => collabApi.previewDocument(selectedDocId),
    enabled: Boolean(selectedDocId),
  });
  const versionsQuery = useQuery({
    queryKey: queryKeys.collab.documentVersions(selectedDocId),
    queryFn: () => collabApi.documentVersions(selectedDocId),
    enabled: Boolean(selectedDocId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.collab.all });
  };

  const createSpaceMutation = useMutation({
    mutationFn: () => collabApi.createDocSpace({ name: spaceName.trim() }),
    onSuccess: () => {
      toast.success('文档空间已创建');
      setSpaceName('');
      setSpaceModalOpen(false);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const createFolderMutation = useMutation({
    mutationFn: () => collabApi.createDocFolder({ spaceId: selectedSpaceId, name: folderName.trim() }),
    onSuccess: () => {
      toast.success('目录已创建');
      setFolderName('');
      setFolderModalOpen(false);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const savePermissionsMutation = useMutation({
    mutationFn: () => collabApi.setDocFolderPermissions(selectedFolderId, permissions),
    onSuccess: () => {
      toast.success('目录权限已保存');
      setPermDrawerOpen(false);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (!uploadFile) throw new Error('请选择文件');
      const uploaded = await collabApi.uploadFile(uploadFile);
      return collabApi.registerDocument({
        folderId: selectedFolderId,
        title: docTitle.trim() || uploadFile.name,
        fileId: uploaded.fileId,
      });
    },
    onSuccess: () => {
      toast.success('文档已上传');
      setDocTitle('');
      setUploadFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setUploadDrawerOpen(false);
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const versionMutation = useMutation({
    mutationFn: async () => {
      if (!versionFile) throw new Error('请选择新版本文件');
      const uploaded = await collabApi.uploadFile(versionFile);
      return collabApi.addDocumentVersion(selectedDocId, {
        fileId: uploaded.fileId,
        changeNote: versionNote.trim() || undefined,
      });
    },
    onSuccess: () => {
      toast.success('新版本已上传');
      setVersionFile(null);
      setVersionNote('');
      if (versionInputRef.current) versionInputRef.current.value = '';
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const shareMutation = useMutation({
    mutationFn: () => collabApi.createShare(selectedDocId),
    onSuccess: (result) => {
      setShareResult(result);
      toast.success('外部链接已生成，请及时复制保存');
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const addPermission = () => {
    if (permForm.subjectType !== 'all' && !permForm.subjectId) {
      toast.error('请选择授权对象');
      return;
    }
    setPermissions((prev) => [
      ...prev,
      {
        subjectType: permForm.subjectType,
        subjectId: permForm.subjectType === 'all' ? null : permForm.subjectId,
        access: permForm.access,
        includeSubOrg: permForm.includeSubOrg,
      },
    ]);
  };

  const filteredDocs = useMemo(() => {
    const kw = (filters.keyword ?? '').trim().toLowerCase();
    return (docsQuery.data?.items ?? []).filter(
      (doc) => !kw || doc.title.toLowerCase().includes(kw) || doc.filename.toLowerCase().includes(kw),
    );
  }, [docsQuery.data, filters]);

  const selectedDoc = useMemo(
    () => (docsQuery.data?.items ?? []).find((item) => item.id === selectedDocId),
    [docsQuery.data, selectedDocId],
  );

  const shareFullUrl = shareResult
    ? `${window.location.origin}/public/doc-share/${shareResult.shareUrl.split('/').pop()}`
    : '';

  const docColumns: Array<DataTableColumn<DocDocumentItem>> = [
    {
      id: 'title',
      header: '文档标题',
      cell: ({ row }) => (
        <div className="flex min-w-[220px] items-center gap-2.5">
          <FileText className="h-4 w-4 shrink-0 text-ink-3" />
          <div className="min-w-0">
            <p className="truncate font-medium text-ink">{row.original.title}</p>
            <p className="truncate text-xs text-ink-3">{row.original.filename}</p>
          </div>
        </div>
      ),
    },
    {
      id: 'version',
      header: '版本',
      cell: ({ row }) => <StatusTag tone="info" className="num" label={`v${row.original.version}`} />,
    },
    {
      id: 'size',
      header: '大小',
      cell: ({ row }) => <span className="num text-xs text-ink-2">{formatSize(row.original.sizeBytes)}</span>,
    },
    {
      id: 'uploader',
      header: '上传人',
      cell: ({ row }) => <span className="text-ink-2">{row.original.uploaderName ?? '—'}</span>,
    },
    {
      id: 'updatedAt',
      header: '更新时间',
      cell: ({ row }) => <span className="num text-xs text-ink-3">{formatTime(row.original.updatedAt)}</span>,
    },
    {
      id: 'actions',
      header: '操作',
      cell: ({ row }) => (
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setSelectedDocId(row.original.id);
              setShareResult(null);
            }}
          >
            <Eye className="h-3.5 w-3.5" /> 预览
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              void downloadFile(collabApi.documentContentUrl(row.original.id), row.original.filename).catch(
                (err: Error) => toast.error(err.message),
              )
            }
          >
            <Download className="h-3.5 w-3.5" /> 下载
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="文档库"
        description="空间与目录分级权限管理、在线文档预览、多版本追溯与可控外部分享。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {selectedFolder && selectedSpace?.canManage && (
              <Button variant="outline" onClick={() => setPermDrawerOpen(true)}>
                <ShieldCheck className="h-4 w-4" /> 目录权限
              </Button>
            )}
            {selectedFolder?.access === 'write' && (
              <Button onClick={() => setUploadDrawerOpen(true)}>
                <Upload className="h-4 w-4" /> 上传文档
              </Button>
            )}
          </div>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[260px_1fr]">
        {/* 左侧空间与目录树 */}
        <Card className="h-fit">
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2">
                <Folder className="h-4 w-4 text-primary" /> 空间与目录
              </CardTitle>
              {canCreateSpace && (
                <Button size="sm" variant="ghost" onClick={() => setSpaceModalOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> 空间
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            {spaces.map((space) => (
              <div key={space.id} className="space-y-1">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSelectedSpaceId(space.id)}
                    className={`flex flex-1 items-center justify-between rounded-control px-2.5 py-2 text-left text-sm transition ${
                      selectedSpaceId === space.id
                        ? 'bg-muted font-medium text-ink'
                        : 'text-ink-2 hover:bg-muted/60'
                    }`}
                  >
                    <span className="truncate">{space.name}</span>
                    {space.canManage && <Lock className="h-3.5 w-3.5 shrink-0 text-ink-3" />}
                  </button>
                  {selectedSpaceId === space.id && space.canManage && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label="新建目录"
                      onClick={() => setFolderModalOpen(true)}
                    >
                      <FolderPlus className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>

                {selectedSpaceId === space.id && (
                  <div className="ml-3 space-y-1 border-l border-line pl-2.5">
                    {space.folders.map((folder) => {
                      const active = selectedFolderId === folder.id;
                      return (
                        <button
                          key={folder.id}
                          type="button"
                          onClick={() => {
                            setSelectedFolderId(folder.id);
                            setSelectedDocId('');
                            setShareResult(null);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-control px-2.5 py-1.5 text-left text-[13px] transition ${
                            active
                              ? 'bg-primary/12 font-medium text-primary'
                              : 'text-ink-2 hover:bg-muted/70'
                          }`}
                        >
                          <span className="truncate">
                            {folder.parentId ? '└ ' : ''}
                            {folder.name}
                          </span>
                          <span className="shrink-0 whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-xs text-ink-3">
                            {folder.access === 'write' ? '读写' : folder.access === 'read' ? '只读' : '无权'}
                          </span>
                        </button>
                      );
                    })}
                    {space.folders.length === 0 && (
                      <p className="px-2 py-1 text-xs text-ink-3">暂无目录</p>
                    )}
                  </div>
                )}
              </div>
            ))}
            {!treeQuery.isLoading && spaces.length === 0 && (
              <p className="text-sm text-ink-3">暂无可见文档空间</p>
            )}
          </CardContent>
        </Card>

        {/* 右侧文档台账 */}
        <div className="space-y-4">
          <FilterBar
            fields={DOC_FILTER_FIELDS}
            value={filters}
            onChange={setFilters}
            onReset={() => setFilters({ keyword: '' })}
            extra={
              selectedFolder ? (
                <div className="flex items-center gap-2 text-xs text-ink-3">
                  <span className="font-medium text-ink">
                    {selectedSpace?.name} / {selectedFolder.name}
                  </span>
                  <StatusTag
                    tone={selectedFolder.access === 'write' ? 'success' : 'neutral'}
                    label={selectedFolder.access === 'write' ? '可读写' : selectedFolder.access === 'read' ? '仅只读' : '无权限'}
                  />
                </div>
              ) : undefined
            }
          />

          <DataTable
            columns={docColumns}
            data={filteredDocs}
            rowKey={(doc) => doc.id}
            loading={docsQuery.isLoading}
            onRowClick={(doc) => {
              setSelectedDocId(doc.id);
              setShareResult(null);
            }}
            emptyTitle="该目录暂无文档"
            emptyDescription={
              selectedFolder?.access === 'write'
                ? '点击右上角「上传文档」将 SOP、制度或表格归档到此目录。'
                : '当前目录暂无可见文档。'
            }
          />
        </div>
      </div>

      {/* 弹窗 1：新建空间 */}
      <Modal
        open={spaceModalOpen}
        title="新建文档空间"
        description="按业务域或部门创建独立的知识与文档空间。"
        width="sm"
        onClose={() => setSpaceModalOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setSpaceModalOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!spaceName.trim() || createSpaceMutation.isPending}
              onClick={() => createSpaceMutation.mutate()}
            >
              创建空间
            </Button>
          </>
        }
      >
        <FormField label="空间名称" required>
          <Input
            placeholder="例如：研发与工艺文档中心"
            value={spaceName}
            onChange={(e) => setSpaceName(e.target.value)}
          />
        </FormField>
      </Modal>

      {/* 弹窗 2：新建目录 */}
      <Modal
        open={folderModalOpen}
        title="新建目录"
        description={selectedSpace ? `所属空间：${selectedSpace.name}` : undefined}
        width="sm"
        onClose={() => setFolderModalOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setFolderModalOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!folderName.trim() || createFolderMutation.isPending}
              onClick={() => createFolderMutation.mutate()}
            >
              创建目录
            </Button>
          </>
        }
      >
        <FormField label="目录名称" required>
          <Input
            placeholder="例如：首件检验标准"
            value={folderName}
            onChange={(e) => setFolderName(e.target.value)}
          />
        </FormField>
      </Modal>

      {/* 抽屉 1：上传文档 */}
      <FormDrawer
        open={uploadDrawerOpen}
        title="上传文档"
        description={selectedFolder ? `目标目录：${selectedSpace?.name} / ${selectedFolder.name}` : undefined}
        width="md"
        onClose={() => setUploadDrawerOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setUploadDrawerOpen(false)}>
              取消
            </Button>
            <Button disabled={!uploadFile || uploadMutation.isPending} onClick={() => uploadMutation.mutate()}>
              <Upload className="h-4 w-4" /> {uploadMutation.isPending ? '上传中…' : '开始上传'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FormField label="文档标题" hint="留空时默认使用上传文件原名">
            <Input
              placeholder="例如：一号产线操作指导书"
              value={docTitle}
              onChange={(e) => setDocTitle(e.target.value)}
            />
          </FormField>
          <FormField label="选择文件" required hint="支持 PDF、DOCX、XLSX、图片与纯文本">
            <input
              ref={fileInputRef}
              type="file"
              className="block w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1 file:text-[13px] file:font-medium file:text-ink"
              accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg,.gif,.webp,.txt,.json,text/*"
              onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
            />
          </FormField>
        </div>
      </FormDrawer>

      {/* 抽屉 2：目录权限 */}
      <FormDrawer
        open={permDrawerOpen}
        title="目录权限设置"
        description={selectedFolder ? `当前目录：${selectedFolder.name}` : undefined}
        width="md"
        onClose={() => setPermDrawerOpen(false)}
        footer={
          <>
            <Button variant="outline" onClick={() => setPermDrawerOpen(false)}>
              取消
            </Button>
            <Button disabled={savePermissionsMutation.isPending} onClick={() => savePermissionsMutation.mutate()}>
              {savePermissionsMutation.isPending ? '保存中…' : '保存权限'}
            </Button>
          </>
        }
      >
        <div className="space-y-5">
          <div className="space-y-3 rounded-xl border border-line bg-muted/45 p-4">
            <p className="text-[13px] font-semibold text-ink">新增授权条目</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="授权范围">
                <Select
                  value={permForm.subjectType}
                  onChange={(e) =>
                    setPermForm({
                      ...permForm,
                      subjectType: e.target.value as DocFolderPermission['subjectType'],
                      subjectId: '',
                    })
                  }
                >
                  <option value="org_unit">按部门</option>
                  <option value="user">按成员</option>
                  <option value="all">全员</option>
                </Select>
              </FormField>
              <FormField label="权限级别">
                <Select
                  value={permForm.access}
                  onChange={(e) => setPermForm({ ...permForm, access: e.target.value as 'read' | 'write' })}
                >
                  <option value="read">仅只读</option>
                  <option value="write">可读写</option>
                </Select>
              </FormField>
            </div>
            {permForm.subjectType === 'org_unit' && (
              <FormField label="目标部门" required>
                <Select
                  value={permForm.subjectId}
                  onChange={(e) => setPermForm({ ...permForm, subjectId: e.target.value })}
                >
                  <option value="">请选择部门</option>
                  {(unitsQuery.data ?? []).map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
            {permForm.subjectType === 'user' && (
              <FormField label="目标成员" required>
                <Select
                  value={permForm.subjectId}
                  onChange={(e) => setPermForm({ ...permForm, subjectId: e.target.value })}
                >
                  <option value="">请选择成员</option>
                  {(peopleQuery.data ?? []).map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}
            {permForm.subjectType === 'org_unit' && (
              <div className="flex items-center justify-between pt-1">
                <span className="text-[13px] text-ink-2">同时包含下级部门</span>
                <Switch
                  checked={permForm.includeSubOrg}
                  onChange={(checked) => setPermForm({ ...permForm, includeSubOrg: checked })}
                />
              </div>
            )}
            <Button size="sm" variant="outline" onClick={addPermission}>
              <Plus className="h-3.5 w-3.5" /> 添加到权限列表
            </Button>
          </div>

          <div className="space-y-2">
            <p className="text-[13px] font-semibold text-ink">已配置权限（{permissions.length}）</p>
            {permissions.map((perm, index) => (
              <div
                key={`${perm.subjectType}-${perm.subjectId}-${index}`}
                className="flex items-center justify-between rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink">
                    {perm.subjectType === 'all'
                      ? '全员'
                      : perm.subjectType === 'org_unit'
                        ? unitsQuery.data?.find((unit) => unit.id === perm.subjectId)?.name ?? perm.subjectId
                        : peopleQuery.data?.find((person) => person.id === perm.subjectId)?.name ?? perm.subjectId}
                  </span>
                  <StatusTag
                    tone={perm.access === 'write' ? 'success' : 'neutral'}
                    label={perm.access === 'write' ? '读写' : '只读'}
                  />
                  {perm.subjectType === 'org_unit' && perm.includeSubOrg && (
                    <span className="text-xs text-ink-3">含下级</span>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setPermissions((prev) => prev.filter((_, i) => i !== index))}
                >
                  移除
                </Button>
              </div>
            ))}
            {permissions.length === 0 && <p className="text-sm text-ink-3">暂未配置额外授权条目。</p>}
          </div>
        </div>
      </FormDrawer>

      {/* 抽屉 3：文档预览、分享与版本追溯 */}
      <FormDrawer
        open={Boolean(selectedDocId)}
        title={previewQuery.data?.document.title ?? selectedDoc?.title ?? '文档预览'}
        description={
          previewQuery.data
            ? `${previewQuery.data.document.filename} · v${previewQuery.data.document.version} · ${formatSize(previewQuery.data.document.sizeBytes)}`
            : undefined
        }
        width="lg"
        onClose={() => {
          setSelectedDocId('');
          setShareResult(null);
        }}
        footer={
          previewQuery.data ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void downloadFile(
                      collabApi.documentContentUrl(selectedDocId),
                      previewQuery.data.document.filename,
                    ).catch((error: Error) => toast.error(error.message))
                  }
                >
                  <Download className="h-3.5 w-3.5" /> 下载原文件
                </Button>
                {(selectedDoc?.access === 'write' || selectedFolder?.access === 'write') && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={shareMutation.isPending}
                    onClick={() => shareMutation.mutate()}
                  >
                    <Share2 className="h-3.5 w-3.5" /> 生成外部分享链接
                  </Button>
                )}
              </div>
              <Button variant="outline" size="sm" onClick={() => setSelectedDocId('')}>
                关闭
              </Button>
            </div>
          ) : undefined
        }
      >
        {previewQuery.data && (
          <div className="space-y-5">
            {shareResult && (
              <div className="space-y-2 rounded-xl border border-success/25 bg-success/10 p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-[13px] font-medium text-success">
                    <Link2 className="h-4 w-4" /> 外部只读链接（有效期至 {formatTime(shareResult.expiresAt)}）
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void navigator.clipboard?.writeText(shareFullUrl);
                      toast.success('分享链接已复制');
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" /> 复制链接
                  </Button>
                </div>
                <p className="num break-all text-xs text-ink">{shareFullUrl}</p>
              </div>
            )}

            <PreviewRenderer preview={previewQuery.data.preview} contentUrl={previewQuery.data.contentUrl} />

            {/* 历史版本与上传新版 */}
            <div className="space-y-3 border-t border-line pt-4">
              <p className="text-[13px] font-semibold text-ink">版本历史</p>
              {selectedFolder?.access === 'write' && (
                <div className="space-y-3 rounded-xl border border-line bg-muted/45 p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FormField label="版本更新说明">
                      <Input
                        placeholder="简述本次修订内容（可选）"
                        value={versionNote}
                        onChange={(e) => setVersionNote(e.target.value)}
                      />
                    </FormField>
                    <FormField label="选择新版本文件">
                      <input
                        ref={versionInputRef}
                        type="file"
                        className="block w-full rounded-control border border-line bg-surface px-2.5 py-1.5 text-xs text-ink"
                        accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg,.gif,.webp,.txt,.json,text/*"
                        onChange={(e) => setVersionFile(e.target.files?.[0] ?? null)}
                      />
                    </FormField>
                  </div>
                  <Button
                    size="sm"
                    disabled={!versionFile || versionMutation.isPending}
                    onClick={() => versionMutation.mutate()}
                  >
                    <Upload className="h-3.5 w-3.5" /> {versionMutation.isPending ? '上传中…' : '发布新版本'}
                  </Button>
                </div>
              )}

              <div className="space-y-2">
                {(versionsQuery.data?.items ?? []).map((version) => (
                  <div
                    key={String(version.id ?? version.version)}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-sm"
                  >
                    <div className="flex items-center gap-2">
                      <StatusTag tone="info" className="num" label={`v${String(version.version)}`} />
                      <span className="text-ink">{String(version.changeNote ?? '常规更新')}</span>
                    </div>
                    <span className="num text-xs text-ink-3">{formatTime(String(version.createdAt ?? ''))}</span>
                  </div>
                ))}
                {(versionsQuery.data?.items ?? []).length === 0 && (
                  <p className="text-sm text-ink-3">暂无历史修订记录</p>
                )}
              </div>
            </div>
          </div>
        )}
      </FormDrawer>
    </div>
  );
}
