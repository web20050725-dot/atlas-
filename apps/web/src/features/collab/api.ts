import { http } from '@/lib/http';

export interface AnnouncementItem {
  id: string;
  title: string;
  content: string;
  pinned: boolean;
  status: string;
  targetAll: boolean;
  targetOrgIds: string[];
  publishedBy: string;
  publisherName: string | null;
  publishedAt: string;
  isRead: boolean;
  readAt: string | null;
  recipientCount: number;
  readCount: number;
  unreadCount: number;
  canManage?: boolean;
}

export interface AnnouncementReceipt {
  userId: string;
  name: string;
  username: string;
  readAt?: string;
}

export interface AnnouncementReceipts {
  announcementId: string;
  title: string;
  recipientCount: number;
  readCount: number;
  unreadCount: number;
  read: AnnouncementReceipt[];
  unread: AnnouncementReceipt[];
}

export interface ReportTemplateField {
  code: string;
  label: string;
  type: 'text' | 'textarea';
  required: boolean;
  placeholder?: string;
}

export interface ReportTemplate {
  code: string;
  name: string;
  description: string;
  fields: ReportTemplateField[];
}

export interface ReportListItem {
  id: string;
  templateCode: string;
  templateName: string;
  title: string;
  contentPreview: string;
  reportDate: string;
  authorId: string;
  authorName: string | null;
  authorUsername: string | null;
  orgUnitName: string | null;
  status: 'submitted' | 'reviewed';
  submittedAt: string;
  reviewedAt: string | null;
  reviewComment: string | null;
  commentCount: number;
}

export interface ReportComment {
  id: string;
  authorId: string;
  authorName: string | null;
  content: string;
  createdAt: string;
}

export interface ReportDetail {
  id: string;
  templateCode: string;
  templateName: string;
  title: string;
  content: string;
  dataJson: Record<string, unknown>;
  reportDate: string;
  authorId: string;
  authorName: string | null;
  authorUsername: string | null;
  orgUnitName: string | null;
  status: 'submitted' | 'reviewed';
  submittedAt: string;
  reviewerId: string | null;
  reviewerName: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  commentCount: number;
  comments?: ReportComment[];
}

export interface MissingReportStats {
  date: string;
  reportDate: string;
  templateCode: string;
  expectedCount: number;
  submittedCount: number;
  leaveCount: number;
  missingCount: number;
  missing: Array<{ userId: string; name: string; username: string; orgUnitName: string | null }>;
  submitted: Array<{ userId: string; name: string; username: string; orgUnitName: string | null }>;
  excludedLeave: Array<{ userId: string; name: string; username: string; orgUnitName: string | null }>;
}

export interface ScheduleParticipant {
  userId: string;
  name: string;
  username: string;
}

export interface ScheduleOccurrence {
  scheduleId: string;
  occurrenceStart: string;
  occurrenceEnd: string;
  title: string;
  description: string;
  location: string | null;
  allDay: boolean;
  organizerId: string;
  organizerName: string | null;
  recurrenceRule: string | null;
  reminderMinutes: number | null;
  isOrganizer: boolean;
  completed: boolean;
  completedAt: string | null;
  participants: ScheduleParticipant[];
}

export interface ScheduleDetail {
  id: string;
  title: string;
  description: string;
  location: string | null;
  startAt: string;
  endAt: string;
  allDay: boolean;
  organizerId: string;
  organizerName: string | null;
  recurrenceRule: string | null;
  reminderMinutes: number | null;
  isOrganizer: boolean;
  participants: ScheduleParticipant[];
  completions: Array<{ occurrenceStart: string; completedAt: string }>;
}

export interface ProjectListItem {
  id: string;
  code: string;
  name: string;
  description: string;
  status: 'active' | 'archived';
  ownerId: string;
  ownerName: string | null;
  startDate: string | null;
  endDate: string | null;
  taskCount: number;
  doneCount: number;
  progress: number;
  statusCounts: Record<'todo' | 'in_progress' | 'review' | 'done', number>;
  updatedAt: string;
}

export interface ProjectVersion {
  id: string;
  projectId: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  status: 'active' | 'done';
  sort: number;
  taskCount?: number;
  doneCount?: number;
}

export interface CollabTask {
  id: string;
  projectId: string;
  projectName: string | null;
  versionId: string | null;
  versionName: string | null;
  title: string;
  description: string;
  status: 'todo' | 'in_progress' | 'review' | 'done';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  assigneeId: string | null;
  assigneeName: string | null;
  creatorId: string;
  creatorName?: string | null;
  dueDate: string | null;
  sort: number;
  createdAt: string;
  updatedAt: string;
  comments?: Array<{
    id: string;
    authorId: string;
    authorName: string | null;
    content: string;
    createdAt: string;
  }>;
}

export interface ProjectDetail {
  id: string;
  code: string;
  name: string;
  description: string;
  status: 'active' | 'archived';
  ownerId: string;
  ownerName: string | null;
  createdBy: string;
  creatorName: string | null;
  startDate: string | null;
  endDate: string | null;
  canManage: boolean;
  versions: ProjectVersion[];
  tasks: CollabTask[];
  statusCounts: Record<'todo' | 'in_progress' | 'review' | 'done', number>;
  progress: number;
}

export interface ProjectTimelineItem {
  id: string;
  taskId: string | null;
  actorId: string;
  actorName: string | null;
  action: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface DocFolder {
  id: string;
  spaceId: string;
  parentId: string | null;
  name: string;
  access: 'read' | 'write' | 'none';
  createdAt: string;
  permissions?: DocFolderPermission[];
}

export interface DocFolderPermission {
  id?: string;
  subjectType: 'user' | 'org_unit' | 'all';
  subjectId: string | null;
  access: 'read' | 'write';
  includeSubOrg: boolean;
}

export interface DocSpace {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  canManage: boolean;
  folders: DocFolder[];
}

export interface DocDocumentItem {
  id: string;
  spaceId: string;
  folderId: string;
  folderName: string | null;
  title: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  version: number;
  uploadedBy: string;
  uploaderName: string | null;
  createdAt: string;
  updatedAt: string;
  access?: string;
  canWrite?: boolean;
}

export interface DocPreviewResult {
  document: {
    id: string;
    title: string;
    filename: string;
    mimeType: string;
    version: number;
    sizeBytes: number;
  };
  preview:
    | { kind: 'pdf'; text: string; pageCount: number; truncated: boolean }
    | { kind: 'docx'; text: string; truncated: boolean }
    | { kind: 'xlsx'; sheets: Array<{ name: string; rows: string[][] }>; truncated: boolean }
    | { kind: 'image'; mimeType: string }
    | { kind: 'text'; text: string; truncated: boolean }
    | { kind: 'unsupported'; message: string };
  contentUrl: string;
}

export interface PublicDocShareResult {
  document: {
    title: string;
    filename: string;
    mimeType: string;
    version: number;
    sizeBytes: number;
  };
  preview: DocPreviewResult['preview'];
  contentUrl: string;
}

export interface UploadedFileResult {
  fileId: string;
  url: string;
  filename: string;
  size: number;
  mimeType: string;
  sha256: string;
}

function queryString(params: Record<string, string | number | boolean | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const collabApi = {
  /* 公告 */
  announcements(params: { page?: number; pageSize?: number; includeArchived?: boolean } = {}) {
    return http.get<{ items: AnnouncementItem[]; total: number; page: number; pageSize: number }>(
      `/collab/announcements${queryString(params)}`,
    );
  },
  createAnnouncement(payload: {
    title: string;
    content: string;
    pinned?: boolean;
    targetAll?: boolean;
    targetOrgIds?: string[];
  }) {
    return http.post<AnnouncementItem>('/collab/announcements', payload);
  },
  announcementDetail(id: string) {
    return http.get<AnnouncementItem>(`/collab/announcements/${id}`);
  },
  readAnnouncement(id: string) {
    return http.post<{ announcementId: string; readAt: string; alreadyRead: boolean }>(
      `/collab/announcements/${id}/read`,
    );
  },
  announcementReceipts(id: string) {
    return http.get<AnnouncementReceipts>(`/collab/announcements/${id}/reads`);
  },
  remindAnnouncement(id: string) {
    return http.post<{ announcementId: string; reminded: number; notificationIds: string[] }>(
      `/collab/announcements/${id}/remind`,
    );
  },
  exportUnreadUrl(id: string) {
    return `/collab/announcements/${id}/unread/export`;
  },

  /* 汇报 */
  reportTemplates() {
    return http.get<ReportTemplate[]>('/collab/report-templates');
  },
  reports(params: {
    scope?: 'mine' | 'team';
    templateCode?: string;
    reportDate?: string;
    page?: number;
    pageSize?: number;
  } = {}) {
    return http.get<{ items: ReportListItem[]; total: number; page: number; pageSize: number }>(
      `/collab/reports${queryString(params)}`,
    );
  },
  createReport(payload: {
    templateCode: string;
    title: string;
    content: string;
    dataJson?: Record<string, unknown>;
    reportDate?: string;
  }) {
    return http.post<ReportDetail>('/collab/reports', payload);
  },
  reportDetail(id: string) {
    return http.get<ReportDetail>(`/collab/reports/${id}`);
  },
  reviewReport(id: string, comment: string) {
    return http.post<ReportDetail>(`/collab/reports/${id}/review`, { comment });
  },
  addReportComment(id: string, content: string) {
    return http.post<ReportComment>(`/collab/reports/${id}/comments`, { content });
  },
  missingReports(params: { date?: string; templateCode?: string } = {}) {
    return http.get<MissingReportStats>(`/collab/reports/missing${queryString(params)}`);
  },
  addLeaveDays(payload: { userId: string; dates: string[]; reason?: string }) {
    return http.post<{ userId: string; dates: string[]; inserted: number }>(
      '/collab/reports/leave-days',
      payload,
    );
  },

  /* 日程 */
  schedules(params: { from?: string; to?: string } = {}) {
    return http.get<{ from: string; to: string; items: ScheduleOccurrence[] }>(
      `/collab/schedules${queryString(params)}`,
    );
  },
  createSchedule(payload: {
    title: string;
    description?: string;
    location?: string | null;
    startAt: string;
    endAt: string;
    allDay?: boolean;
    participantIds?: string[];
    recurrenceRule?: string | null;
    reminderMinutes?: number | null;
  }) {
    return http.post<ScheduleDetail>('/collab/schedules', payload);
  },
  scheduleDetail(id: string) {
    return http.get<ScheduleDetail>(`/collab/schedules/${id}`);
  },
  completeSchedule(id: string, occurrenceStart: string) {
    return http.post<{
      scheduleId: string;
      occurrenceStart: string;
      completedAt: string;
      alreadyCompleted: boolean;
    }>(`/collab/schedules/${id}/complete`, { occurrenceStart });
  },

  /* 项目与任务 */
  projects() {
    return http.get<{ items: ProjectListItem[] }>('/collab/projects');
  },
  createProject(payload: {
    code: string;
    name: string;
    description?: string;
    ownerId?: string;
    startDate?: string;
    endDate?: string;
  }) {
    return http.post<ProjectDetail>('/collab/projects', payload);
  },
  projectDetail(id: string) {
    return http.get<ProjectDetail>(`/collab/projects/${id}`);
  },
  updateProject(id: string, payload: Record<string, unknown>) {
    return http.patch<ProjectDetail>(`/collab/projects/${id}`, payload);
  },
  createProjectVersion(
    projectId: string,
    payload: { name: string; startDate?: string; endDate?: string; status?: 'active' | 'done' },
  ) {
    return http.post<ProjectVersion>(`/collab/projects/${projectId}/versions`, payload);
  },
  createTask(
    projectId: string,
    payload: {
      title: string;
      description?: string;
      versionId?: string | null;
      assigneeId?: string | null;
      priority?: string;
      status?: string;
      dueDate?: string | null;
    },
  ) {
    return http.post<CollabTask>(`/collab/projects/${projectId}/tasks`, payload);
  },
  taskDetail(id: string) {
    return http.get<CollabTask>(`/collab/tasks/${id}`);
  },
  updateTask(id: string, payload: Record<string, unknown>) {
    return http.patch<CollabTask>(`/collab/tasks/${id}`, payload);
  },
  addTaskComment(id: string, content: string) {
    return http.post(`/collab/tasks/${id}/comments`, { content });
  },
  projectTimeline(projectId: string, limit = 50) {
    return http.get<{ items: ProjectTimelineItem[] }>(
      `/collab/projects/${projectId}/timeline${queryString({ limit })}`,
    );
  },

  /* 文档库 */
  docTree() {
    return http.get<{ spaces: DocSpace[] }>('/collab/docs/tree');
  },
  createDocSpace(payload: { name: string; description?: string }) {
    return http.post('/collab/docs/spaces', payload);
  },
  createDocFolder(payload: { spaceId: string; parentId?: string | null; name: string }) {
    return http.post('/collab/docs/folders', payload);
  },
  setDocFolderPermissions(folderId: string, permissions: DocFolderPermission[]) {
    return http.put<{ folderId: string; permissions: DocFolderPermission[] }>(
      `/collab/docs/folders/${folderId}/permissions`,
      { permissions },
    );
  },
  documents(params: { folderId?: string; spaceId?: string } = {}) {
    return http.get<{ items: DocDocumentItem[] }>(
      `/collab/docs/documents${queryString(params)}`,
    );
  },
  registerDocument(payload: { folderId: string; title: string; fileId: string; changeNote?: string }) {
    return http.post<DocDocumentItem>('/collab/docs/documents', payload);
  },
  documentDetail(id: string) {
    return http.get<DocDocumentItem>(`/collab/docs/documents/${id}`);
  },
  documentVersions(id: string) {
    return http.get<{ items: Array<Record<string, unknown>> }>(`/collab/docs/documents/${id}/versions`);
  },
  addDocumentVersion(id: string, payload: { fileId: string; changeNote?: string }) {
    return http.post<DocDocumentItem>(`/collab/docs/documents/${id}/versions`, payload);
  },
  previewDocument(id: string, version?: number) {
    return http.get<DocPreviewResult>(
      `/collab/docs/documents/${id}/preview${queryString({ version })}`,
    );
  },
  documentContentUrl(id: string, version?: number) {
    return `/collab/docs/documents/${id}/content${queryString({ version })}`;
  },
  createShare(id: string, payload: { expiresAt?: string } = {}) {
    return http.post<{ id: string; documentId: string; token: string; shareUrl: string; expiresAt: string }>(
      `/collab/docs/documents/${id}/shares`,
      payload,
    );
  },
  revokeShare(shareId: string) {
    return http.delete<{ id: string; revokedAt: string }>(`/collab/docs/shares/${shareId}`);
  },
  uploadFile(file: File) {
    const form = new FormData();
    form.append('file', file, file.name);
    return http.post<UploadedFileResult>('/files/upload', form);
  },
  publicShare(token: string) {
    return http.get<PublicDocShareResult>(`/public/doc-shares/${token}`);
  },
};