import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import * as XLSX from 'xlsx';
import { AppException, ERROR_CODES, type CurrentUser } from '@atlas/shared-types';
import type { AuthContext } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../../common/security/password.service';
import { LicenseService } from '../system/license.service';
import { OrgRepository, type UserSummary } from './org.repository';
import { assertEmploymentSet, normalizeDate, pickDirectManager } from './org.domain';
import type {
  CreateInviteInput,
  CreateUserInput,
  ImportRowInput,
  OffboardInput,
  ReplaceEmploymentsInput,
  UpdateUserInput,
  UserListQueryInput,
} from './org.schemas';

const PERMISSIONS = {
  treeRead: 'org:tree:read',
  userRead: 'org:user:read',
  userWrite: 'org:user:write',
  userOffboard: 'org:user:offboard',
} as const;

const IMPORT_HEADERS = [
  '账号',
  '姓名',
  '手机',
  '邮箱',
  '工号',
  '组织编码',
  '岗位编码',
  '直属上级账号',
  '是否主职',
  '入职日期',
] as const;

const HEADER_ALIASES: Record<string, keyof ImportRowInput> = {
  账号: 'username',
  username: 'username',
  姓名: 'name',
  name: 'name',
  手机: 'phone',
  phone: 'phone',
  邮箱: 'email',
  email: 'email',
  工号: 'employeeNo',
  employeeno: 'employeeNo',
  组织编码: 'orgCode',
  orgcode: 'orgCode',
  岗位编码: 'positionCode',
  positioncode: 'positionCode',
  直属上级账号: 'managerUsername',
  managerusername: 'managerUsername',
  是否主职: 'isPrimary',
  isprimary: 'isPrimary',
  入职日期: 'startAt',
  startat: 'startAt',
};

function stringValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).trim();
}

function booleanValue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  const normalized = stringValue(value).toLowerCase();
  return ['true', '1', '是', 'y', 'yes', '主职'].includes(normalized);
}

@Injectable()
export class OrgService {
  constructor(
    @Inject(OrgRepository) private readonly repository: OrgRepository,
    @Inject(PasswordService) private readonly passwordService: PasswordService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LicenseService) private readonly licenses: LicenseService,
  ) {}

  async listTypes(auth: AuthContext) {
    this.assertPermission(auth.currentUser, PERMISSIONS.treeRead);
    return this.repository.listTypes(auth.tenant.id);
  }

  async getTree(auth: AuthContext, includeArchived: boolean) {
    this.assertPermission(auth.currentUser, PERMISSIONS.treeRead);
    const units = await this.repository.listTree(auth.tenant.id, includeArchived);
    const byId = new Map(units.map((unit) => [unit.id, unit]));
    const [headcountByUnit, leaderNames] = await Promise.all([
      this.repository.countActiveEmploymentsByUnit(auth.tenant.id),
      this.repository.listUserNamesByIds(
        auth.tenant.id,
        units.map((unit) => unit.leaderId).filter((id): id is string => Boolean(id)),
      ),
    ]);
    const nodes = units.map((unit) => ({
      id: unit.id,
      parentId: unit.parentId,
      typeCode: unit.typeCode,
      name: unit.name,
      code: unit.code,
      leaderId: unit.leaderId,
      leaderName: unit.leaderId ? (leaderNames.get(unit.leaderId) ?? null) : null,
      headcount: headcountByUnit.get(unit.id) ?? 0,
      depth: unit.depth,
      sort: unit.sort,
      status: unit.status,
      extra: unit.extra,
      children: [] as unknown[],
    }));
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const roots: unknown[] = [];
    for (const node of nodes) {
      if (node.parentId && nodeById.has(node.parentId)) {
        nodeById.get(node.parentId)?.children.push(node);
      } else {
        roots.push(node);
      }
    }
    return {
      items: roots,
      total: nodes.length,
      orphanParentIds: nodes
        .filter((node) => node.parentId && !byId.has(node.parentId))
        .map((node) => node.parentId),
    };
  }

  async listGrades(auth: AuthContext) {
    this.assertPermission(auth.currentUser, PERMISSIONS.treeRead);
    return this.repository.listGrades(auth.tenant.id);
  }

  async listPositions(auth: AuthContext) {
    this.assertPermission(auth.currentUser, PERMISSIONS.treeRead);
    return this.repository.listPositions(auth.tenant.id);
  }

  async listUsers(auth: AuthContext, query: UserListQueryInput) {
    this.assertPermission(auth.currentUser, PERMISSIONS.userRead);
    return this.repository.listUsers(auth.tenant.id, query);
  }

  async getUser(auth: AuthContext, userId: string): Promise<UserSummary> {
    this.assertPermission(auth.currentUser, PERMISSIONS.userRead);
    return this.loadUser(auth.tenant.id, userId);
  }

  async getImportTemplate(auth: AuthContext): Promise<Buffer> {
    this.assertPermission(auth.currentUser, PERMISSIONS.userWrite);
    return this.buildImportTemplate();
  }

  async createUser(auth: AuthContext, input: CreateUserInput): Promise<UserSummary> {
    this.assertPermission(auth.currentUser, PERMISSIONS.userWrite);
    await this.licenses.assertCanAddHumanUser(auth.tenant.id);
    await this.validateEmployments(auth.tenant.id, input.employments);
    await this.validateRoles(auth.tenant.id, input.roleIds);
    this.passwordService.assertStrong(input.password, input.username);
    const passwordHash = await this.passwordService.hash(input.password);

    const created = await this.repository.createUser({
      tenantId: auth.tenant.id,
      username: input.username,
      name: input.name,
      phone: input.phone,
      email: input.email,
      employeeNo: input.employeeNo,
      passwordHash,
      employments: input.employments,
      roleIds: input.roleIds,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'org.user.create',
      targetType: 'user',
      targetId: created.id,
      detail: { username: created.username, employments: input.employments.length },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.loadUser(auth.tenant.id, created.id);
  }

  async updateUser(
    auth: AuthContext,
    userId: string,
    patch: UpdateUserInput,
  ): Promise<UserSummary> {
    this.assertPermission(auth.currentUser, PERMISSIONS.userWrite);
    const target = await this.repository.getUserById(auth.tenant.id, userId);
    if (!target) throw new AppException(ERROR_CODES.NOT_FOUND, '人员不存在', 404);
    if (target.isServiceAccount) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '服务账号不支持人员资料维护', 403);
    }
    if (patch.status === 'disabled' && target.isSuperAdmin) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '不能停用超级管理员', 403);
    }
    const updated = await this.repository.updateUser(auth.tenant.id, userId, patch);
    if (!updated) throw new AppException(ERROR_CODES.NOT_FOUND, '人员不存在', 404);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'org.user.update',
      targetType: 'user',
      targetId: userId,
      detail: { fields: Object.keys(patch) },
      result: 'ok',
      ip: auth.session.ip,
    });
    if (patch.status === 'disabled') {
      await this.audit.record({
        tenantId: auth.tenant.id,
        userId: auth.user.id,
        channel: auth.via,
        action: 'org.user.disable',
        targetType: 'user',
        targetId: userId,
        result: 'ok',
        ip: auth.session.ip,
      });
    }
    return this.loadUser(auth.tenant.id, userId);
  }

  async resetPassword(
    auth: AuthContext,
    userId: string,
    newPassword?: string,
  ): Promise<{ temporaryPassword?: string }> {
    this.assertPermission(auth.currentUser, PERMISSIONS.userWrite);
    const target = await this.repository.getUserById(auth.tenant.id, userId);
    if (!target) throw new AppException(ERROR_CODES.NOT_FOUND, '人员不存在', 404);
    if (target.isServiceAccount) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '服务账号不支持人工重置密码', 403);
    }
    const password = newPassword ?? this.generateTemporaryPassword();
    this.passwordService.assertStrong(password, target.username);
    const passwordHash = await this.passwordService.hash(password);
    const ok = await this.repository.resetPassword(
      auth.tenant.id,
      userId,
      passwordHash,
      auth.session.id,
    );
    if (!ok) throw new AppException(ERROR_CODES.NOT_FOUND, '人员不存在', 404);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'org.user.reset_password',
      targetType: 'user',
      targetId: userId,
      result: 'ok',
      ip: auth.session.ip,
    });
    return newPassword ? {} : { temporaryPassword: password };
  }

  async replaceEmployments(
    auth: AuthContext,
    userId: string,
    input: ReplaceEmploymentsInput,
  ): Promise<UserSummary> {
    this.assertPermission(auth.currentUser, PERMISSIONS.userWrite);
    const target = await this.repository.getUserById(auth.tenant.id, userId);
    if (!target) throw new AppException(ERROR_CODES.NOT_FOUND, '人员不存在', 404);
    if (target.isServiceAccount) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '服务账号不支持任职维护', 403);
    }
    await this.validateEmployments(auth.tenant.id, input.employments);
    await this.repository.replaceEmployments(auth.tenant.id, userId, input.employments);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'org.user.employments.update',
      targetType: 'user',
      targetId: userId,
      detail: { count: input.employments.length },
      result: 'ok',
      ip: auth.session.ip,
    });
    return this.loadUser(auth.tenant.id, userId);
  }

  async offboard(auth: AuthContext, userId: string, input: OffboardInput) {
    this.assertPermission(auth.currentUser, PERMISSIONS.userOffboard);
    if (auth.user.id === userId) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '不能办理本人离职', 400);
    }
    const target = await this.repository.getUserById(auth.tenant.id, userId);
    if (!target) throw new AppException(ERROR_CODES.NOT_FOUND, '人员不存在', 404);
    if (target.isServiceAccount || target.isSuperAdmin) {
      throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, '服务账号或超级管理员不能办理离职', 403);
    }
    if (target.status === 'disabled') {
      throw new AppException(ERROR_CODES.CONFLICT, '该人员已离职或已停用', 409);
    }
    if (input.transferToUserId) {
      if (input.transferToUserId === userId) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '接替人不能是离职人员本人', 400);
      }
      const transferTo = await this.repository.getUserById(auth.tenant.id, input.transferToUserId);
      if (!transferTo || transferTo.status !== 'active' || transferTo.isServiceAccount) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '接替人必须是本租户在职人员', 400);
      }
    }
    const result = await this.repository.offboard({
      tenantId: auth.tenant.id,
      targetUserId: userId,
      actorUserId: auth.user.id,
      transferToUserId: input.transferToUserId,
      revokeIdentities: input.revokeIdentities,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'org.user_offboard',
      targetType: 'user',
      targetId: userId,
      detail: { ...result, transferToUserId: input.transferToUserId ?? null },
      result: 'ok',
      ip: auth.session.ip,
    });
    return {
      userId,
      status: 'disabled',
      transferToUserId: input.transferToUserId ?? null,
      ...result,
    };
  }

  async createInvite(auth: AuthContext, input: CreateInviteInput) {
    this.assertPermission(auth.currentUser, PERMISSIONS.userWrite);
    if (input.orgUnitId) {
      const org = await this.repository.getUnitById(auth.tenant.id, input.orgUnitId);
      if (!org || org.status !== 'active') {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '邀请组织不存在或已归档', 400);
      }
    }
    if (input.positionId) {
      const positions = await this.repository.getPositionsByIds(auth.tenant.id, [input.positionId]);
      if (!positions[0] || positions[0].status !== 'active') {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '邀请岗位不存在或已停用', 400);
      }
    }
    await this.validateRoles(auth.tenant.id, input.roleIds);
    const invite = await this.repository.createInvite(auth.tenant.id, auth.user.id, input);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'org.invite.create',
      targetType: 'invite',
      targetId: invite.id,
      detail: { maxUses: invite.maxUses, expiresAt: invite.expiresAt.toISOString() },
      result: 'ok',
      ip: auth.session.ip,
    });
    return {
      id: invite.id,
      token: invite.token,
      inviteUrl: `/invite/${invite.token}`,
      expiresAt: invite.expiresAt,
      maxUses: invite.maxUses,
    };
  }

  buildImportTemplate(): Buffer {
    const rows = [
      [...IMPORT_HEADERS],
      [
        'zhangsan',
        '张三',
        '13800000000',
        'zhangsan@example.com',
        'A0001',
        'HQ',
        '',
        '',
        '是',
        normalizeDate(undefined),
      ],
    ];
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet['!cols'] = IMPORT_HEADERS.map(() => ({ wch: 18 }));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, '人员导入');
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  async previewImport(auth: AuthContext, contentBase64: string) {
    this.assertPermission(auth.currentUser, PERMISSIONS.userWrite);
    const rows = this.parseImport(contentBase64);
    const validation = await this.repository.validateImportRows(auth.tenant.id, rows);
    const errors = validation.filter((row) => !row.valid);
    return {
      filename: '人员导入.xlsx',
      rows: rows.map((row, index) => ({ ...row, validation: validation[index] })),
      summary: {
        total: rows.length,
        valid: validation.length - errors.length,
        invalid: errors.length,
      },
    };
  }

  async commitImport(auth: AuthContext, rows: ImportRowInput[], defaultPassword?: string) {
    this.assertPermission(auth.currentUser, PERMISSIONS.userWrite);
    const validation = await this.repository.validateImportRows(auth.tenant.id, rows);
    const invalid = validation.filter((row) => !row.valid);
    if (invalid.length > 0) {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '导入数据存在错误，请先修正预览中的问题',
        400,
        invalid,
      );
    }
    await this.licenses.assertCanAddHumanUser(auth.tenant.id, rows.length);
    const password = defaultPassword ?? this.generateTemporaryPassword();
    this.passwordService.assertStrong(password, rows[0]?.username);
    const passwordHash = await this.passwordService.hash(password);
    const result = await this.repository.commitImport({
      tenantId: auth.tenant.id,
      rows,
      passwordHash,
      actorUserId: auth.user.id,
    });
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      channel: auth.via,
      action: 'org.user.import',
      targetType: 'user',
      detail: result,
      result: 'ok',
      ip: auth.session.ip,
    });
    return {
      ...result,
      temporaryPassword: defaultPassword ? undefined : password,
    };
  }

  async directManagers(auth: AuthContext, userId: string): Promise<string[]> {
    this.assertPermission(auth.currentUser, PERMISSIONS.userRead);
    return this.resolveDirectManager(auth.tenant.id, userId);
  }

  async managerChain(
    auth: AuthContext,
    userId: string,
    targetGradeCode?: string,
  ): Promise<string[]> {
    this.assertPermission(auth.currentUser, PERMISSIONS.userRead);
    let targetLevel: number | null = null;
    if (targetGradeCode) {
      const grade = await this.repository.getGradeByCode(auth.tenant.id, targetGradeCode);
      if (!grade) throw new AppException(ERROR_CODES.NOT_FOUND, '目标职级不存在', 404);
      targetLevel = grade.level;
    }
    const result: string[] = [];
    const seen = new Set<string>([userId]);
    let currentUserId = userId;
    for (let level = 0; level < 10; level += 1) {
      const managers = await this.resolveDirectManager(auth.tenant.id, currentUserId);
      const next = managers.find((manager) => !seen.has(manager));
      if (!next) break;
      result.push(next);
      seen.add(next);
      if (targetLevel !== null) {
        const primary = await this.repository.getPrimaryEmployment(auth.tenant.id, next);
        if (primary?.employment.gradeCode) {
          const grade = await this.repository.getGradeByCode(
            auth.tenant.id,
            primary.employment.gradeCode,
          );
          if (grade && grade.level >= targetLevel) break;
        }
      }
      currentUserId = next;
    }
    return result;
  }

  private async resolveDirectManager(tenantId: string, userId: string): Promise<string[]> {
    const primary = await this.repository.getPrimaryEmployment(tenantId, userId);
    if (!primary) return [];
    const ancestors = await this.repository.getOrgAncestors(tenantId, primary.org);
    return pickDirectManager({
      userId,
      managerId: primary.employment.managerId,
      orgLeaderId: primary.org.leaderId,
      ancestorLeaderIds: ancestors
        .filter((org) => org.id !== primary.org.id)
        .map((org) => org.leaderId),
    });
  }

  private async loadUser(tenantId: string, userId: string): Promise<UserSummary> {
    const user = await this.repository.getUserSummary(tenantId, userId);
    if (!user) throw new AppException(ERROR_CODES.NOT_FOUND, '人员不存在', 404);
    return user;
  }

  private async validateEmployments(tenantId: string, employments: CreateUserInput['employments']) {
    assertEmploymentSet(employments);
    const units = await this.repository.getUnitsByIds(
      tenantId,
      employments.map((employment) => employment.orgUnitId),
    );
    const unitMap = new Map(units.map((unit) => [unit.id, unit]));
    for (const employment of employments) {
      const unit = unitMap.get(employment.orgUnitId);
      if (!unit || unit.status !== 'active') {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '任职组织不存在或已归档', 400, [
          { field: 'employments', message: employment.orgUnitId },
        ]);
      }
    }
    const positionIds = employments
      .map((employment) => employment.positionId)
      .filter((id): id is string => Boolean(id));
    if (positionIds.length > 0) {
      const positions = await this.repository.getPositionsByIds(tenantId, positionIds);
      const positionMap = new Map(positions.map((position) => [position.id, position]));
      for (const employment of employments) {
        if (!employment.positionId) continue;
        const position = positionMap.get(employment.positionId);
        if (!position || position.status !== 'active') {
          throw new AppException(ERROR_CODES.VALIDATION_FAILED, '任职岗位不存在或已停用', 400, [
            { field: 'employments', message: employment.positionId },
          ]);
        }
      }
    }
    const managerIds = employments
      .map((employment) => employment.managerId)
      .filter((id): id is string => Boolean(id));
    for (const managerId of managerIds) {
      const manager = await this.repository.getUserById(tenantId, managerId);
      if (!manager || manager.status !== 'active') {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, '直属上级不存在或已停用', 400, [
          { field: 'managerId', message: managerId },
        ]);
      }
    }
    const gradeCodes = [
      ...new Set(
        employments
          .map((employment) => employment.gradeCode)
          .filter((code): code is string => Boolean(code)),
      ),
    ];
    for (const code of gradeCodes) {
      const grade = await this.repository.getGradeByCode(tenantId, code);
      if (!grade) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, `职级不存在：${code}`, 400, [
          { field: 'gradeCode', message: code },
        ]);
      }
    }
  }

  private async validateRoles(tenantId: string, roleIds: string[] | undefined): Promise<void> {
    if (!roleIds || roleIds.length === 0) return;
    const roles = await this.repository.getRolesByIds(tenantId, roleIds);
    if (roles.length !== new Set(roleIds).size || roles.some((role) => role.status !== 'active')) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, '角色不存在或已停用', 400, [
        { field: 'roleIds', message: '请刷新角色列表后重试' },
      ]);
    }
  }

  private parseImport(contentBase64: string): ImportRowInput[] {
    let workbook: XLSX.WorkBook;
    try {
      const buffer = Buffer.from(contentBase64, 'base64');
      if (buffer.length === 0) throw new Error('空文件');
      workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
    } catch {
      throw new AppException(
        ERROR_CODES.VALIDATION_FAILED,
        '无法解析 Excel 文件，请使用系统模板',
        400,
      );
    }
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, 'Excel 文件没有工作表', 400);
    }
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) throw new AppException(ERROR_CODES.VALIDATION_FAILED, 'Excel 工作表为空', 400);
    const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
    if (raw.length === 0) {
      throw new AppException(ERROR_CODES.VALIDATION_FAILED, 'Excel 没有数据行', 400);
    }
    return raw.map((row, index) => {
      const mapped: Partial<Record<keyof ImportRowInput, unknown>> = {};
      for (const [header, value] of Object.entries(row)) {
        const key = HEADER_ALIASES[header.trim()] ?? HEADER_ALIASES[header.trim().toLowerCase()];
        if (key) mapped[key] = value;
      }
      const username = stringValue(mapped.username);
      if (!username) {
        throw new AppException(ERROR_CODES.VALIDATION_FAILED, `第 ${index + 2} 行缺少账号`, 400);
      }
      return {
        username,
        name: stringValue(mapped.name),
        phone: stringValue(mapped.phone) || undefined,
        email: stringValue(mapped.email) || undefined,
        employeeNo: stringValue(mapped.employeeNo) || undefined,
        orgCode: stringValue(mapped.orgCode),
        positionCode: stringValue(mapped.positionCode) || undefined,
        managerUsername: stringValue(mapped.managerUsername) || undefined,
        isPrimary: booleanValue(mapped.isPrimary),
        startAt: stringValue(mapped.startAt) || undefined,
      };
    });
  }

  private generateTemporaryPassword(): string {
    const body = randomBytes(9)
      .toString('base64url')
      .replace(/[^A-Za-z0-9]/g, '');
    return `Atlas@${body.slice(0, 10)}1aA`;
  }

  private assertPermission(currentUser: CurrentUser, code: string): void {
    if (
      currentUser.isConfigAdmin ||
      currentUser.permissions.includes('*') ||
      currentUser.permissions.includes(code)
    ) {
      return;
    }
    throw new AppException(ERROR_CODES.AUTH_FORBIDDEN, `缺少权限：${code}`, 403);
  }
}
