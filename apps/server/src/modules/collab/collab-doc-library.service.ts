import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission, hasPermission } from '../../common/auth/permissions';
import { DATABASE } from '../../common/db/database.module';
import type { Database } from '../../common/db/db';
import { users } from '../../common/db/schema/auth';
import { employments, orgUnits } from '../../common/db/schema/org';
import { files } from '../../common/db/schema/report';
import {
  collabDocDocuments,
  collabDocFolders,
  collabDocPermissions,
  collabDocShares,
  collabDocSpaces,
  collabDocVersions,
} from '../../common/db/schema/collab';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { FileService } from '../file/file.service';
import { extractDocumentPreview } from './collab.doc-preview';
import type {
  CreateDocDocumentInput,
  CreateDocFolderInput,
  CreateDocShareInput,
  CreateDocSpaceInput,
  CreateDocVersionInput,
  SetDocFolderPermissionsInput,
} from './collab.schemas';

const PREVIEWABLE_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
]);

type AccessLevel = 'none' | 'read' | 'write';

interface UserOrgContext {
  orgUnitIds: Set<string>;
  paths: string[];
}

function maxAccess(current: AccessLevel, next: AccessLevel): AccessLevel {
  const rank: Record<AccessLevel, number> = { none: 0, read: 1, write: 2 };
  return rank[next] > rank[current] ? next : current;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function folderPathMatches(includeSubOrg: boolean, userPath: string, subjectPath: string): boolean {
  if (includeSubOrg) return userPath === subjectPath || userPath.startsWith(`${subjectPath}.`);
  return userPath === subjectPath;
}

@Injectable()
export class CollabDocLibraryService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(FileService) private readonly fileService: FileService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private async loadUserOrgContext(tenantId: string, userId: string): Promise<UserOrgContext> {
    const openRows = await this.db
      .select({ orgUnitId: employments.orgUnitId, path: orgUnits.path })
      .from(employments)
      .innerJoin(orgUnits, eq(employments.orgUnitId, orgUnits.id))
      .where(
        and(
          eq(employments.tenantId, tenantId),
          eq(employments.userId, userId),
          isNull(employments.endAt),
          eq(orgUnits.status, 'active'),
        ),
      );
    return {
      orgUnitIds: new Set(openRows.map((row) => row.orgUnitId)),
      paths: openRows.map((row) => row.path),
    };
  }

  private async getFolderChain(
    tenantId: string,
    folderId: string,
    folderMap?: Map<string, typeof collabDocFolders.$inferSelect>,
  ): Promise<Array<typeof collabDocFolders.$inferSelect>> {
    const chain: Array<typeof collabDocFolders.$inferSelect> = [];
    const seen = new Set<string>();
    let currentId: string | null = folderId;
    while (currentId) {
      if (seen.has(currentId)) break;
      seen.add(currentId);
      let folder: typeof collabDocFolders.$inferSelect | undefined;
      if (folderMap) {
        folder = folderMap.get(currentId);
      } else {
        const rows = await this.db
          .select()
          .from(collabDocFolders)
          .where(and(eq(collabDocFolders.tenantId, tenantId), eq(collabDocFolders.id, currentId)))
          .limit(1);
        folder = rows[0];
      }
      if (!folder) break;
      chain.push(folder);
      currentId = folder.parentId;
    }
    return chain;
  }

  private async evaluateAccess(
    auth: AuthContext,
    folder: typeof collabDocFolders.$inferSelect,
    space: typeof collabDocSpaces.$inferSelect,
    options?: {
      folderMap?: Map<string, typeof collabDocFolders.$inferSelect>;
      permissionsByFolder?: Map<string, Array<typeof collabDocPermissions.$inferSelect>>;
      orgPathMap?: Map<string, string>;
      userOrg?: UserOrgContext;
    },
  ): Promise<AccessLevel> {
    if (auth.currentUser.isConfigAdmin || space.ownerId === auth.user.id) return 'write';
    const chain = await this.getFolderChain(auth.tenant.id, folder.id, options?.folderMap);
    const folderIds = chain.map((item) => item.id);
    let permissions: Array<typeof collabDocPermissions.$inferSelect> = [];
    if (options?.permissionsByFolder) {
      for (const id of folderIds) {
        permissions.push(...(options.permissionsByFolder.get(id) ?? []));
      }
    } else if (folderIds.length > 0) {
      permissions = await this.db
        .select()
        .from(collabDocPermissions)
        .where(
          and(
            eq(collabDocPermissions.tenantId, auth.tenant.id),
            inArray(collabDocPermissions.folderId, folderIds),
          ),
        );
    }
    if (permissions.length === 0) return 'none';
    const userOrg = options?.userOrg ?? (await this.loadUserOrgContext(auth.tenant.id, auth.user.id));
    const orgPathMap = options?.orgPathMap ?? new Map<string, string>();
    let level: AccessLevel = 'none';
    for (const permission of permissions) {
      let matched = false;
      if (permission.subjectType === 'all') {
        matched = true;
      } else if (permission.subjectType === 'user') {
        matched = permission.subjectId === auth.user.id;
      } else if (permission.subjectType === 'org_unit' && permission.subjectId) {
        let subjectPath = orgPathMap.get(permission.subjectId);
        if (subjectPath === undefined) {
          const orgRows = await this.db
            .select({ path: orgUnits.path, status: orgUnits.status })
            .from(orgUnits)
            .where(
              and(
                eq(orgUnits.tenantId, auth.tenant.id),
                eq(orgUnits.id, permission.subjectId),
              ),
            )
            .limit(1);
          subjectPath = orgRows[0]?.status === 'active' ? orgRows[0].path : undefined;
          orgPathMap.set(permission.subjectId, subjectPath ?? '');
        }
        if (subjectPath) {
          matched = userOrg.paths.some((userPath) =>
            folderPathMatches(permission.includeSubOrg, userPath, subjectPath as string),
          );
        }
      }
      if (matched) {
        level = maxAccess(level, permission.access === 'write' ? 'write' : 'read');
      }
    }
    return level;
  }

  private async assertSpaceManage(
    auth: AuthContext,
    space: typeof collabDocSpaces.$inferSelect,
  ): Promise<void> {
    if (
      auth.currentUser.isConfigAdmin ||
      space.ownerId === auth.user.id ||
      hasPermission(auth.currentUser, 'collab:doc:manage')
    ) {
      return;
    }
    throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅空间所有者或文档管理员可执行该操作', 403);
  }

  private async getFolderWithSpace(auth: AuthContext, folderId: string) {
    const [folder] = await this.db
      .select()
      .from(collabDocFolders)
      .where(and(eq(collabDocFolders.tenantId, auth.tenant.id), eq(collabDocFolders.id, folderId)))
      .limit(1);
    if (!folder) throw new AppException(ERROR_CODES.NOT_FOUND, '目录不存在', 404);
    const [space] = await this.db
      .select()
      .from(collabDocSpaces)
      .where(and(eq(collabDocSpaces.tenantId, auth.tenant.id), eq(collabDocSpaces.id, folder.spaceId)))
      .limit(1);
    if (!space) throw new AppException(ERROR_CODES.NOT_FOUND, '文档空间不存在', 404);
    return { folder, space };
  }

  private async assertFolderAccess(
    auth: AuthContext,
    folderId: string,
    required: 'read' | 'write',
  ): Promise<{ folder: typeof collabDocFolders.$inferSelect; space: typeof collabDocSpaces.$inferSelect; access: AccessLevel }> {
    const { folder, space } = await this.getFolderWithSpace(auth, folderId);
    const access = await this.evaluateAccess(auth, folder, space);
    const allowed = required === 'write' ? access === 'write' : access !== 'none';
    if (!allowed) {
      throw new AppException(
        ERROR_CODES.IAM_FORBIDDEN,
        required === 'write' ? '无权修改该文档目录' : '无权访问该文档目录',
        403,
      );
    }
    return { folder, space, access };
  }

  private async assertDocumentRead(auth: AuthContext, documentId: string) {
    const [document] = await this.db
      .select()
      .from(collabDocDocuments)
      .where(
        and(
          eq(collabDocDocuments.tenantId, auth.tenant.id),
          eq(collabDocDocuments.id, documentId),
        ),
      )
      .limit(1);
    if (!document) throw new AppException(ERROR_CODES.NOT_FOUND, '文档不存在', 404);
    const { folder, space, access } = await this.assertFolderAccess(auth, document.folderId, 'read');
    return { document, folder, space, access };
  }

  private async assertDocumentWrite(auth: AuthContext, documentId: string) {
    const result = await this.assertDocumentRead(auth, documentId);
    if (result.access !== 'write' && result.document.uploadedBy !== auth.user.id) {
      const canManage =
        auth.currentUser.isConfigAdmin ||
        result.space.ownerId === auth.user.id ||
        hasPermission(auth.currentUser, 'collab:doc:manage');
      if (!canManage) {
        throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅文档上传人或目录可写人员可修改', 403);
      }
    }
    return result;
  }

  private async loadFileRecord(tenantId: string, fileId: string) {
    const [file] = await this.db
      .select()
      .from(files)
      .where(and(eq(files.tenantId, tenantId), eq(files.id, fileId)))
      .limit(1);
    if (!file) throw new AppException(ERROR_CODES.NOT_FOUND, '文件不存在', 404);
    if (!PREVIEWABLE_MIME_TYPES.has(file.mimeType.toLowerCase())) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '该文件类型不支持加入文档库在线预览（支持 PDF/DOCX/XLSX/图片/文本）',
        400,
      );
    }
    return file;
  }

  async createSpace(auth: AuthContext, input: CreateDocSpaceInput) {
    assertPermission(auth.currentUser, 'collab:doc:manage');
    const [space] = await this.db
      .insert(collabDocSpaces)
      .values({
        tenantId: auth.tenant.id,
        name: input.name,
        description: input.description,
        ownerId: auth.user.id,
      })
      .returning();
    if (!space) throw new Error('文档空间创建失败');
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.doc.space_create',
      targetType: 'collab_doc_space',
      targetId: space.id,
      detail: { name: space.name },
      result: 'ok',
      ip: auth.session.ip,
    });
    return {
      id: space.id,
      name: space.name,
      description: space.description,
      ownerId: space.ownerId,
      createdAt: space.createdAt,
    };
  }

  async createFolder(auth: AuthContext, input: CreateDocFolderInput) {
    const [space] = await this.db
      .select()
      .from(collabDocSpaces)
      .where(
        and(eq(collabDocSpaces.tenantId, auth.tenant.id), eq(collabDocSpaces.id, input.spaceId)),
      )
      .limit(1);
    if (!space) throw new AppException(ERROR_CODES.NOT_FOUND, '文档空间不存在', 404);
    const canManageSpace =
      auth.currentUser.isConfigAdmin ||
      space.ownerId === auth.user.id ||
      hasPermission(auth.currentUser, 'collab:doc:manage');
    if (!canManageSpace) {
      if (!input.parentId) {
        throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅空间所有者或文档管理员可创建目录', 403);
      }
      await this.assertFolderAccess(auth, input.parentId, 'write');
    }
    if (input.parentId) {
      const [parent] = await this.db
        .select({ id: collabDocFolders.id, spaceId: collabDocFolders.spaceId })
        .from(collabDocFolders)
        .where(
          and(
            eq(collabDocFolders.tenantId, auth.tenant.id),
            eq(collabDocFolders.id, input.parentId),
          ),
        )
        .limit(1);
      if (!parent || parent.spaceId !== input.spaceId) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '上级目录不存在或不属于该空间', 400);
      }
    }
    const [folder] = await this.db
      .insert(collabDocFolders)
      .values({
        tenantId: auth.tenant.id,
        spaceId: input.spaceId,
        parentId: input.parentId ?? null,
        name: input.name,
        createdBy: auth.user.id,
      })
      .returning();
    if (!folder) throw new Error('目录创建失败');
    return {
      id: folder.id,
      spaceId: folder.spaceId,
      parentId: folder.parentId,
      name: folder.name,
      createdAt: folder.createdAt,
    };
  }

  async setFolderPermissions(auth: AuthContext, folderId: string, input: SetDocFolderPermissionsInput) {
    const { folder, space } = await this.getFolderWithSpace(auth, folderId);
    await this.assertSpaceManage(auth, space);
    const orgIds = input.permissions
      .filter((item) => item.subjectType === 'org_unit' && item.subjectId)
      .map((item) => item.subjectId as string);
    if (orgIds.length > 0) {
      const orgRows = await this.db
        .select({ id: orgUnits.id })
        .from(orgUnits)
        .where(
          and(
            eq(orgUnits.tenantId, auth.tenant.id),
            eq(orgUnits.status, 'active'),
            inArray(orgUnits.id, [...new Set(orgIds)]),
          ),
        );
      if (orgRows.length !== new Set(orgIds).size) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '授权部门不存在或已停用', 400);
      }
    }
    const userIds = input.permissions
      .filter((item) => item.subjectType === 'user' && item.subjectId)
      .map((item) => item.subjectId as string);
    if (userIds.length > 0) {
      const userRows = await this.db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.tenantId, auth.tenant.id),
            eq(users.status, 'active'),
            inArray(users.id, [...new Set(userIds)]),
          ),
        );
      if (userRows.length !== new Set(userIds).size) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '授权人员不存在或已停用', 400);
      }
    }
    const inserted = await this.db.transaction(async (tx) => {
      await tx
        .delete(collabDocPermissions)
        .where(
          and(
            eq(collabDocPermissions.tenantId, auth.tenant.id),
            eq(collabDocPermissions.folderId, folderId),
          ),
        );
      if (input.permissions.length === 0) return [];
      return tx
        .insert(collabDocPermissions)
        .values(
          input.permissions.map((item) => ({
            tenantId: auth.tenant.id,
            folderId,
            subjectType: item.subjectType,
            subjectId: item.subjectType === 'all' ? null : (item.subjectId ?? null),
            access: item.access,
            includeSubOrg: item.includeSubOrg,
          })),
        )
        .returning();
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.doc.permission_set',
      targetType: 'collab_doc_folder',
      targetId: folderId,
      detail: {
        folderName: folder.name,
        permissions: input.permissions.map((item) => ({
          subjectType: item.subjectType,
          subjectId: item.subjectType === 'all' ? null : item.subjectId,
          access: item.access,
          includeSubOrg: item.includeSubOrg,
        })),
      },
      result: 'ok',
      ip: auth.session.ip,
    });
    return {
      folderId,
      permissions: inserted.map((row) => ({
        id: row.id,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        access: row.access,
        includeSubOrg: row.includeSubOrg,
      })),
    };
  }

  async tree(auth: AuthContext) {
    const [spaces, folders, permissions] = await Promise.all([
      this.db
        .select()
        .from(collabDocSpaces)
        .where(eq(collabDocSpaces.tenantId, auth.tenant.id))
        .orderBy(asc(collabDocSpaces.createdAt)),
      this.db
        .select()
        .from(collabDocFolders)
        .where(eq(collabDocFolders.tenantId, auth.tenant.id))
        .orderBy(asc(collabDocFolders.createdAt)),
      this.db
        .select()
        .from(collabDocPermissions)
        .where(eq(collabDocPermissions.tenantId, auth.tenant.id)),
    ]);
    const folderMap = new Map(folders.map((folder) => [folder.id, folder]));
    const permissionsByFolder = new Map<string, Array<typeof collabDocPermissions.$inferSelect>>();
    for (const permission of permissions) {
      const list = permissionsByFolder.get(permission.folderId) ?? [];
      list.push(permission);
      permissionsByFolder.set(permission.folderId, list);
    }
    const orgRows = await this.db
      .select({ id: orgUnits.id, path: orgUnits.path })
      .from(orgUnits)
      .where(eq(orgUnits.tenantId, auth.tenant.id));
    const orgPathMap = new Map(orgRows.map((row) => [row.id, row.path]));
    const userOrg = await this.loadUserOrgContext(auth.tenant.id, auth.user.id);

    const resultSpaces = [];
    for (const space of spaces) {
      const canManage =
        auth.currentUser.isConfigAdmin ||
        space.ownerId === auth.user.id ||
        hasPermission(auth.currentUser, 'collab:doc:manage');
      const spaceFolders = folders.filter((folder) => folder.spaceId === space.id);
      const folderItems = [];
      for (const folder of spaceFolders) {
        const access = canManage
          ? 'write'
          : await this.evaluateAccess(auth, folder, space, {
              folderMap,
              permissionsByFolder,
              orgPathMap,
              userOrg,
            });
        if (!canManage && access === 'none') continue;
        folderItems.push({
          id: folder.id,
          spaceId: folder.spaceId,
          parentId: folder.parentId,
          name: folder.name,
          access,
          createdAt: folder.createdAt,
          permissions: canManage
            ? (permissionsByFolder.get(folder.id) ?? []).map((row) => ({
                id: row.id,
                subjectType: row.subjectType,
                subjectId: row.subjectId,
                access: row.access,
                includeSubOrg: row.includeSubOrg,
              }))
            : undefined,
        });
      }
      if (!canManage && folderItems.length === 0) continue;
      resultSpaces.push({
        id: space.id,
        name: space.name,
        description: space.description,
        ownerId: space.ownerId,
        canManage,
        folders: folderItems,
      });
    }
    return { spaces: resultSpaces };
  }

  async listDocuments(
    auth: AuthContext,
    query: { folderId?: string; spaceId?: string },
  ) {
    const conditions = [eq(collabDocDocuments.tenantId, auth.tenant.id)];
    if (query.folderId) {
      await this.assertFolderAccess(auth, query.folderId, 'read');
      conditions.push(eq(collabDocDocuments.folderId, query.folderId));
    } else if (query.spaceId) {
      const [space] = await this.db
        .select()
        .from(collabDocSpaces)
        .where(
          and(eq(collabDocSpaces.tenantId, auth.tenant.id), eq(collabDocSpaces.id, query.spaceId)),
        )
        .limit(1);
      if (!space) throw new AppException(ERROR_CODES.NOT_FOUND, '文档空间不存在', 404);
      const canManage =
        auth.currentUser.isConfigAdmin ||
        space.ownerId === auth.user.id ||
        hasPermission(auth.currentUser, 'collab:doc:manage');
      const folderRows = await this.db
        .select()
        .from(collabDocFolders)
        .where(
          and(
            eq(collabDocFolders.tenantId, auth.tenant.id),
            eq(collabDocFolders.spaceId, space.id),
          ),
        );
      if (!canManage) {
        const accessibleIds: string[] = [];
        const userOrg = await this.loadUserOrgContext(auth.tenant.id, auth.user.id);
        for (const folder of folderRows) {
          const access = await this.evaluateAccess(auth, folder, space, { userOrg });
          if (access !== 'none') accessibleIds.push(folder.id);
        }
        if (accessibleIds.length === 0) return { items: [] };
        conditions.push(inArray(collabDocDocuments.folderId, accessibleIds));
      } else {
        conditions.push(eq(collabDocDocuments.spaceId, space.id));
      }
    } else if (!auth.currentUser.isConfigAdmin) {
      const [spaces, folderRows] = await Promise.all([
        this.db.select().from(collabDocSpaces).where(eq(collabDocSpaces.tenantId, auth.tenant.id)),
        this.db.select().from(collabDocFolders).where(eq(collabDocFolders.tenantId, auth.tenant.id)),
      ]);
      const spaceMap = new Map(spaces.map((space) => [space.id, space]));
      const orgRows = await this.db
        .select({ id: orgUnits.id, path: orgUnits.path })
        .from(orgUnits)
        .where(eq(orgUnits.tenantId, auth.tenant.id));
      const orgPathMap = new Map(orgRows.map((row) => [row.id, row.path]));
      const folderMap = new Map(folderRows.map((folder) => [folder.id, folder]));
      const permissionsRows = await this.db
        .select()
        .from(collabDocPermissions)
        .where(eq(collabDocPermissions.tenantId, auth.tenant.id));
      const permissionsByFolder = new Map<string, Array<typeof collabDocPermissions.$inferSelect>>();
      for (const permission of permissionsRows) {
        const list = permissionsByFolder.get(permission.folderId) ?? [];
        list.push(permission);
        permissionsByFolder.set(permission.folderId, list);
      }
      const userOrg = await this.loadUserOrgContext(auth.tenant.id, auth.user.id);
      const accessibleIds: string[] = [];
      for (const folder of folderRows) {
        const space = spaceMap.get(folder.spaceId);
        if (!space) continue;
        if (space.ownerId === auth.user.id) {
          accessibleIds.push(folder.id);
          continue;
        }
        const access = await this.evaluateAccess(auth, folder, space, {
          folderMap,
          permissionsByFolder,
          orgPathMap,
          userOrg,
        });
        if (access !== 'none') accessibleIds.push(folder.id);
      }
      if (accessibleIds.length === 0) return { items: [] };
      conditions.push(inArray(collabDocDocuments.folderId, accessibleIds));
    }
    const rows = await this.db
      .select({
        document: collabDocDocuments,
        folderName: collabDocFolders.name,
        uploaderName: users.name,
      })
      .from(collabDocDocuments)
      .leftJoin(collabDocFolders, eq(collabDocDocuments.folderId, collabDocFolders.id))
      .leftJoin(users, eq(collabDocDocuments.uploadedBy, users.id))
      .where(and(...conditions))
      .orderBy(desc(collabDocDocuments.updatedAt));
    return {
      items: rows.map((row) => ({
        id: row.document.id,
        spaceId: row.document.spaceId,
        folderId: row.document.folderId,
        folderName: row.folderName ?? null,
        title: row.document.title,
        filename: row.document.filename,
        mimeType: row.document.mimeType,
        sizeBytes: row.document.sizeBytes,
        version: row.document.version,
        uploadedBy: row.document.uploadedBy,
        uploaderName: row.uploaderName ?? null,
        createdAt: row.document.createdAt,
        updatedAt: row.document.updatedAt,
      })),
    };
  }

  async detailDocument(auth: AuthContext, documentId: string) {
    const { document, folder, space, access } = await this.assertDocumentRead(auth, documentId);
    const uploaderRows = await this.db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, document.uploadedBy))
      .limit(1);
    return {
      id: document.id,
      spaceId: document.spaceId,
      spaceName: space.name,
      folderId: document.folderId,
      folderName: folder.name,
      title: document.title,
      filename: document.filename,
      mimeType: document.mimeType,
      sizeBytes: document.sizeBytes,
      version: document.version,
      uploadedBy: document.uploadedBy,
      uploaderName: uploaderRows[0]?.name ?? null,
      createdAt: document.createdAt,
      updatedAt: document.updatedAt,
      access,
      canWrite: access === 'write' || document.uploadedBy === auth.user.id,
    };
  }

  async registerDocument(auth: AuthContext, input: CreateDocDocumentInput) {
    const { folder, space } = await this.assertFolderAccess(auth, input.folderId, 'write');
    const file = await this.loadFileRecord(auth.tenant.id, input.fileId);
    const document = await this.db.transaction(async (tx) => {
      const [created] = await tx
        .insert(collabDocDocuments)
        .values({
          tenantId: auth.tenant.id,
          spaceId: space.id,
          folderId: folder.id,
          title: input.title,
          fileId: file.id,
          filename: file.filename,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          version: 1,
          uploadedBy: auth.user.id,
        })
        .returning();
      if (!created) throw new Error('文档创建失败');
      await tx.insert(collabDocVersions).values({
        tenantId: auth.tenant.id,
        documentId: created.id,
        version: 1,
        fileId: file.id,
        filename: file.filename,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        changeNote: input.changeNote ?? '初始版本',
        uploadedBy: auth.user.id,
      });
      return created;
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.doc.upload',
      targetType: 'collab_doc_document',
      targetId: document.id,
      detail: {
        title: document.title,
        folderId: folder.id,
        filename: document.filename,
        mimeType: document.mimeType,
        sizeBytes: document.sizeBytes,
      },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.detailDocument(auth, document.id);
  }

  async addVersion(auth: AuthContext, documentId: string, input: CreateDocVersionInput) {
    const { document, folder, space } = await this.assertDocumentWrite(auth, documentId);
    const file = await this.loadFileRecord(auth.tenant.id, input.fileId);
    const nextVersion = document.version + 1;
    const updated = await this.db.transaction(async (tx) => {
      await tx.insert(collabDocVersions).values({
        tenantId: auth.tenant.id,
        documentId,
        version: nextVersion,
        fileId: file.id,
        filename: file.filename,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        changeNote: input.changeNote ?? null,
        uploadedBy: auth.user.id,
      });
      const [row] = await tx
        .update(collabDocDocuments)
        .set({
          fileId: file.id,
          filename: file.filename,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          version: nextVersion,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(collabDocDocuments.tenantId, auth.tenant.id),
            eq(collabDocDocuments.id, documentId),
          ),
        )
        .returning();
      return row;
    });
    if (!updated) throw new Error('文档版本更新失败');
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.doc.version_add',
      targetType: 'collab_doc_document',
      targetId: documentId,
      detail: { version: nextVersion, folderId: folder.id, spaceId: space.id },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.detailDocument(auth, documentId);
  }

  async listVersions(auth: AuthContext, documentId: string) {
    await this.assertDocumentRead(auth, documentId);
    const rows = await this.db
      .select({
        id: collabDocVersions.id,
        version: collabDocVersions.version,
        fileId: collabDocVersions.fileId,
        filename: collabDocVersions.filename,
        mimeType: collabDocVersions.mimeType,
        sizeBytes: collabDocVersions.sizeBytes,
        sha256: collabDocVersions.sha256,
        changeNote: collabDocVersions.changeNote,
        uploadedBy: collabDocVersions.uploadedBy,
        uploaderName: users.name,
        createdAt: collabDocVersions.createdAt,
      })
      .from(collabDocVersions)
      .leftJoin(users, eq(collabDocVersions.uploadedBy, users.id))
      .where(
        and(
          eq(collabDocVersions.tenantId, auth.tenant.id),
          eq(collabDocVersions.documentId, documentId),
        ),
      )
      .orderBy(desc(collabDocVersions.version));
    return {
      items: rows.map((row) => ({
        id: row.id,
        version: row.version,
        fileId: row.fileId,
        filename: row.filename,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        sha256: row.sha256,
        changeNote: row.changeNote,
        uploadedBy: row.uploadedBy,
        uploaderName: row.uploaderName ?? null,
        createdAt: row.createdAt,
      })),
    };
  }

  private async resolveDocumentVersion(
    document: typeof collabDocDocuments.$inferSelect,
    version?: number,
  ): Promise<{ fileId: string; filename: string; mimeType: string; version: number }> {
    if (version === undefined) {
      return {
        fileId: document.fileId,
        filename: document.filename,
        mimeType: document.mimeType,
        version: document.version,
      };
    }
    const [row] = await this.db
      .select()
      .from(collabDocVersions)
      .where(
        and(
          eq(collabDocVersions.tenantId, document.tenantId),
          eq(collabDocVersions.documentId, document.id),
          eq(collabDocVersions.version, version),
        ),
      )
      .limit(1);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '文档版本不存在', 404);
    return { fileId: row.fileId, filename: row.filename, mimeType: row.mimeType, version: row.version };
  }

  async preview(auth: AuthContext, documentId: string, version?: number) {
    const { document } = await this.assertDocumentRead(auth, documentId);
    const resolved = await this.resolveDocumentVersion(document, version);
    const file = await this.fileService.downloadForTenant(auth.tenant.id, resolved.fileId);
    const preview = await extractDocumentPreview(
      resolved.filename,
      resolved.mimeType,
      file.buffer,
    );
    const query = version === undefined ? '' : `?version=${version}`;
    return {
      document: {
        id: document.id,
        title: document.title,
        filename: resolved.filename,
        mimeType: resolved.mimeType,
        version: resolved.version,
        sizeBytes: document.sizeBytes,
      },
      preview,
      contentUrl: `/api/v1/collab/docs/documents/${document.id}/content${query}`,
    };
  }

  async content(auth: AuthContext, documentId: string, version?: number) {
    const { document } = await this.assertDocumentRead(auth, documentId);
    const resolved = await this.resolveDocumentVersion(document, version);
    const file = await this.fileService.downloadForTenant(auth.tenant.id, resolved.fileId);
    return file;
  }

  async createShare(auth: AuthContext, documentId: string, input: CreateDocShareInput) {
    const { document } = await this.assertDocumentWrite(auth, documentId);
    const now = new Date();
    const expiresAt = input.expiresAt ?? new Date(now.getTime() + 24 * 60 * 60 * 1000);
    if (expiresAt.getTime() <= now.getTime()) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '分享过期时间必须晚于当前时间', 400);
    }
    const token = randomBytes(24).toString('base64url');
    const tokenHash = hashToken(token);
    const [share] = await this.db
      .insert(collabDocShares)
      .values({
        tenantId: auth.tenant.id,
        documentId,
        tokenHash,
        expiresAt,
        createdBy: auth.user.id,
      })
      .returning();
    if (!share) throw new Error('分享创建失败');
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'collab.doc.share_create',
      targetType: 'collab_doc_document',
      targetId: document.id,
      detail: { shareId: share.id, expiresAt: expiresAt.toISOString() },
      result: 'ok',
      ip: auth.session.ip,
    });
    return {
      id: share.id,
      documentId: document.id,
      token,
      shareUrl: `/public/doc-share/${token}`,
      expiresAt: share.expiresAt,
      createdAt: share.createdAt,
    };
  }

  async revokeShare(auth: AuthContext, shareId: string) {
    const [share] = await this.db
      .select()
      .from(collabDocShares)
      .where(and(eq(collabDocShares.tenantId, auth.tenant.id), eq(collabDocShares.id, shareId)))
      .limit(1);
    if (!share) throw new AppException(ERROR_CODES.NOT_FOUND, '分享不存在', 404);
    await this.assertDocumentWrite(auth, share.documentId);
    const now = new Date();
    await this.db
      .update(collabDocShares)
      .set({ revokedAt: now })
      .where(eq(collabDocShares.id, shareId));
    return { id: shareId, revokedAt: now };
  }

  private async resolvePublicShare(token: string) {
    if (!token || token.length < 16) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '分享链接不存在', 404);
    }
    const tokenHash = hashToken(token);
    const rows = await this.db
      .select({
        share: collabDocShares,
        document: collabDocDocuments,
      })
      .from(collabDocShares)
      .innerJoin(collabDocDocuments, eq(collabDocShares.documentId, collabDocDocuments.id))
      .where(eq(collabDocShares.tokenHash, tokenHash))
      .limit(1);
    const row = rows[0];
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '分享链接不存在', 404);
    if (row.share.revokedAt || row.share.expiresAt.getTime() <= Date.now()) {
      throw new AppException(ERROR_CODES.COLLAB_SHARE_EXPIRED, '分享链接已过期或已撤销', 410);
    }
    return row;
  }

  async publicPreview(token: string) {
    const { document } = await this.resolvePublicShare(token);
    const file = await this.fileService.downloadForTenant(document.tenantId, document.fileId);
    const preview = await extractDocumentPreview(document.filename, document.mimeType, file.buffer);
    return {
      document: {
        title: document.title,
        filename: document.filename,
        mimeType: document.mimeType,
        version: document.version,
        sizeBytes: document.sizeBytes,
      },
      preview,
      contentUrl: `/api/v1/public/doc-shares/${token}/content`,
    };
  }

  async publicContent(token: string) {
    const { document } = await this.resolvePublicShare(token);
    return this.fileService.downloadForTenant(document.tenantId, document.fileId);
  }
}