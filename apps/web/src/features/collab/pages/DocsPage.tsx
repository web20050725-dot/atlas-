import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, Eye, FileText, Folder, FolderPlus, Link2, Lock, Share2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { collabApi, type DocFolderPermission } from '@/features/collab/api';
import { PreviewRenderer } from '@/features/collab/components/PreviewRenderer';
import { orgApi } from '@/features/org/api';
import { downloadFile } from '@/lib/http';
import { queryKeys } from '@/lib/query';
import { useSessionStore } from '@/stores/session';

const inputClass =
  'w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-slate-400';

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

export default function DocsPage() {
  const queryClient = useQueryClient();
  const user = useSessionStore((state) => state.user) as
    | { permissions?: string[]; isConfigAdmin?: boolean }
    | null;
  const canCreateSpace = Boolean(user?.isConfigAdmin || user?.permissions?.includes('collab:doc:manage'));

  const [selectedSpaceId, setSelectedSpaceId] = useState<string>('');
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');
  const [selectedDocId, setSelectedDocId] = useState<string>('');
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

  const spaces = treeQuery.data?.spaces ?? [];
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
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const createFolderMutation = useMutation({
    mutationFn: () => collabApi.createDocFolder({ spaceId: selectedSpaceId, name: folderName.trim() }),
    onSuccess: () => {
      toast.success('目录已创建');
      setFolderName('');
      refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const savePermissionsMutation = useMutation({
    mutationFn: () => collabApi.setDocFolderPermissions(selectedFolderId, permissions),
    onSuccess: () => {
      toast.success('目录权限已保存');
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
      toast.success('外部链接已生成，仅展示一次');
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

  const selectedDoc = useMemo(
    () => (docsQuery.data?.items ?? []).find((item) => item.id === selectedDocId),
    [docsQuery.data, selectedDocId],
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="文档库"
        description="空间/目录权限树、DOCX/PDF/XLSX/图片安全预览、版本管理、外部分享过期失效与 SSRF/权限控制。"
      />

      <div className="grid gap-4 xl:grid-cols-[300px_1fr]">
        <div className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Folder className="h-4 w-4" /> 文档空间
              </CardTitle>
              <CardDescription>目录权限支持按部门/用户/全员读写授权。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {canCreateSpace && (
                <div className="flex gap-1">
                  <input className={inputClass} placeholder="新空间名称" value={spaceName} onChange={(e) => setSpaceName(e.target.value)} />
                  <Button size="sm" disabled={!spaceName.trim() || createSpaceMutation.isPending} onClick={() => createSpaceMutation.mutate()}>
                    新建
                  </Button>
                </div>
              )}
              {spaces.map((space) => (
                <div key={space.id} className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setSelectedSpaceId(space.id)}
                    className={`flex w-full items-center justify-between rounded-control px-2 py-1.5 text-left text-sm ${
                      selectedSpaceId === space.id ? 'bg-muted font-medium text-ink' : 'text-ink-2 hover:bg-muted'
                    }`}
                  >
                    <span className="truncate">{space.name}</span>
                    {space.canManage && <Lock className="h-3 w-3 text-ink-3" />}
                  </button>
                  {selectedSpaceId === space.id && (
                    <div className="ml-3 space-y-1 border-l border-line pl-2">
                      {space.folders.map((folder) => (
                        <button
                          key={folder.id}
                          type="button"
                          onClick={() => {
                            setSelectedFolderId(folder.id);
                            setSelectedDocId('');
                            setShareResult(null);
                          }}
                          className={`flex w-full items-center justify-between rounded-control px-2 py-1 text-left text-xs ${
                            selectedFolderId === folder.id ? 'bg-slate-200 text-ink' : 'text-ink-2 hover:bg-muted'
                          }`}
                        >
                          <span className="truncate">
                            {folder.parentId ? '└ ' : ''}
                            {folder.name}
                          </span>
                          <span className="ml-1 shrink-0 rounded bg-white px-1 text-[10px] text-ink-3">
                            {folder.access === 'write' ? '读写' : folder.access === 'read' ? '只读' : '无权限'}
                          </span>
                        </button>
                      ))}
                      {space.canManage && (
                        <div className="flex gap-1 pt-1">
                          <input className={inputClass} placeholder="新目录" value={folderName} onChange={(e) => setFolderName(e.target.value)} />
                          <Button size="sm" variant="ghost" disabled={!folderName.trim() || createFolderMutation.isPending} onClick={() => createFolderMutation.mutate()}>
                            <FolderPlus className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
              {!treeQuery.isLoading && spaces.length === 0 && <p className="text-xs text-ink-3">暂无可见文档空间</p>}
            </CardContent>
          </Card>

          {selectedFolder && selectedSpace?.canManage && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Lock className="h-4 w-4" /> 目录权限
                </CardTitle>
                <CardDescription>{selectedFolder.name}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {permissions.map((perm, index) => (
                  <div key={`${perm.subjectType}-${perm.subjectId}-${index}`} className="flex items-center justify-between rounded-control border border-line px-2 py-1 text-xs">
                    <span className="text-ink-2">
                      {perm.subjectType === 'all'
                        ? '全员'
                        : perm.subjectType === 'org_unit'
                          ? unitsQuery.data?.find((unit) => unit.id === perm.subjectId)?.name ?? perm.subjectId
                          : peopleQuery.data?.find((person) => person.id === perm.subjectId)?.name ?? perm.subjectId}
                      {' · '}
                      {perm.access === 'write' ? '读写' : '只读'}
                      {perm.subjectType === 'org_unit' && perm.includeSubOrg ? '（含下级）' : ''}
                    </span>
                    <button type="button" className="text-ink-3 hover:text-rose-600" onClick={() => setPermissions((prev) => prev.filter((_, i) => i !== index))}>
                      移除
                    </button>
                  </div>
                ))}
                <select
                  className={inputClass}
                  value={permForm.subjectType}
                  onChange={(e) => setPermForm({ ...permForm, subjectType: e.target.value as DocFolderPermission['subjectType'], subjectId: '' })}
                >
                  <option value="org_unit">按部门</option>
                  <option value="user">按用户</option>
                  <option value="all">全员</option>
                </select>
                {permForm.subjectType === 'org_unit' && (
                  <select className={inputClass} value={permForm.subjectId} onChange={(e) => setPermForm({ ...permForm, subjectId: e.target.value })}>
                    <option value="">选择部门</option>
                    {(unitsQuery.data ?? []).map((unit) => (
                      <option key={unit.id} value={unit.id}>{unit.name}</option>
                    ))}
                  </select>
                )}
                {permForm.subjectType === 'user' && (
                  <select className={inputClass} value={permForm.subjectId} onChange={(e) => setPermForm({ ...permForm, subjectId: e.target.value })}>
                    <option value="">选择用户</option>
                    {(peopleQuery.data ?? []).map((person) => (
                      <option key={person.id} value={person.id}>{person.name}</option>
                    ))}
                  </select>
                )}
                <div className="flex items-center gap-2">
                  <select className={inputClass} value={permForm.access} onChange={(e) => setPermForm({ ...permForm, access: e.target.value as 'read' | 'write' })}>
                    <option value="read">只读</option>
                    <option value="write">读写</option>
                  </select>
                  {permForm.subjectType === 'org_unit' && (
                    <label className="flex shrink-0 items-center gap-1 text-xs text-ink-2">
                      <input type="checkbox" checked={permForm.includeSubOrg} onChange={(e) => setPermForm({ ...permForm, includeSubOrg: e.target.checked })} />
                      含下级
                    </label>
                  )}
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={addPermission}>添加授权</Button>
                  <Button size="sm" disabled={savePermissionsMutation.isPending} onClick={() => savePermissionsMutation.mutate()}>
                    保存权限
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}
        </div>

        <div className="space-y-4">
          {selectedFolder && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">{selectedSpace?.name} / {selectedFolder.name}</CardTitle>
                <CardDescription>
                  当前目录权限：{selectedFolder.access === 'write' ? '读写' : selectedFolder.access === 'read' ? '只读' : '无权限'}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {selectedFolder.access === 'write' && (
                  <div className="grid gap-2 rounded-control border border-line p-3 sm:grid-cols-[1fr_1fr_auto]">
                    <input className={inputClass} placeholder="文档标题（默认文件名）" value={docTitle} onChange={(e) => setDocTitle(e.target.value)} />
                    <input
                      ref={fileInputRef}
                      type="file"
                      className="text-xs"
                      accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg,.gif,.webp,.txt,.json,text/*"
                      onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                    />
                    <Button size="sm" disabled={!uploadFile || uploadMutation.isPending} onClick={() => uploadMutation.mutate()}>
                      <Upload className="mr-1 h-3.5 w-3.5" /> 上传文档
                    </Button>
                  </div>
                )}

                <div className="space-y-2">
                  {(docsQuery.data?.items ?? []).map((doc) => (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => {
                        setSelectedDocId(doc.id);
                        setShareResult(null);
                      }}
                      className={`flex w-full flex-wrap items-center justify-between gap-2 rounded-control border px-3 py-2 text-left ${
                        selectedDocId === doc.id ? 'border-slate-400 bg-muted' : 'border-line hover:bg-muted'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <FileText className="h-4 w-4 shrink-0 text-ink-3" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-ink">{doc.title}</p>
                          <p className="text-xs text-ink-3">
                            {doc.filename} · v{doc.version} · {formatSize(doc.sizeBytes)} · {formatTime(doc.updatedAt)}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs text-ink-3">{doc.uploaderName ?? '—'}</span>
                    </button>
                  ))}
                  {!docsQuery.isLoading && (docsQuery.data?.items ?? []).length === 0 && (
                    <p className="text-sm text-ink-3">该目录暂无文档</p>
                  )}
                </div>
              </CardContent>
            </Card>
          )}

          {selectedDocId && previewQuery.data && (
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Eye className="h-4 w-4" /> {previewQuery.data.document.title}
                    </CardTitle>
                    <CardDescription>
                      {previewQuery.data.document.filename} · v{previewQuery.data.document.version} ·{' '}
                      {formatSize(previewQuery.data.document.sizeBytes)}
                    </CardDescription>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void downloadFile(
                          collabApi.documentContentUrl(selectedDocId),
                          previewQuery.data.document.filename,
                        ).catch((error: Error) => toast.error(error.message))
                      }
                    >
                      <Download className="mr-1 h-3.5 w-3.5" /> 下载
                    </Button>
                    {selectedDoc?.access === 'write' || selectedFolder?.access === 'write' ? (
                      <Button size="sm" variant="ghost" disabled={shareMutation.isPending} onClick={() => shareMutation.mutate()}>
                        <Share2 className="mr-1 h-3.5 w-3.5" /> 创建外部分享
                      </Button>
                    ) : null}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <PreviewRenderer preview={previewQuery.data.preview} contentUrl={previewQuery.data.contentUrl} />
                {shareResult && (
                  <div className="space-y-1 rounded-control border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                    <p className="flex items-center gap-1 font-medium">
                      <Link2 className="h-3.5 w-3.5" /> 外部链接（过期时间 {formatTime(shareResult.expiresAt)}）
                    </p>
                    <p className="break-all font-mono">
                      {window.location.origin}/public/doc-share/{shareResult.shareUrl.split('/').pop()}
                    </p>
                  </div>
                )}
                {selectedFolder?.access === 'write' && (
                  <div className="space-y-2 rounded-control border border-line p-3">
                    <p className="text-xs font-medium text-ink-2">上传新版本</p>
                    <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                      <input className={inputClass} placeholder="版本说明（可选）" value={versionNote} onChange={(e) => setVersionNote(e.target.value)} />
                      <input
                        ref={versionInputRef}
                        type="file"
                        className="text-xs"
                        accept=".pdf,.docx,.xlsx,.png,.jpg,.jpeg,.gif,.webp,.txt,.json,text/*"
                        onChange={(e) => setVersionFile(e.target.files?.[0] ?? null)}
                      />
                      <Button size="sm" disabled={!versionFile || versionMutation.isPending} onClick={() => versionMutation.mutate()}>
                        上传新版本
                      </Button>
                    </div>
                    <div className="space-y-1 text-xs text-ink-3">
                      {(versionsQuery.data?.items ?? []).map((version) => (
                        <p key={String(version.id ?? version.version)}>
                          v{String(version.version)} · {String(version.changeNote ?? '—')} · {formatTime(String(version.createdAt ?? ''))}
                        </p>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}