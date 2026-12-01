import { Body, Controller, Delete, ForbiddenException, Get, Param, Post, Put, Query, Req } from '@nestjs/common'
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger'
import { Type } from 'class-transformer'
import { IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, Min } from 'class-validator'

import { OperLog } from '../../../common/decorators/oper-log.decorator'
import { Perms } from '../../../common/decorators/perms.decorator'
import { DATA_ACTIONS, SUPPORTED_OPERATORS } from '../../../shared/permission/data-policy.util'
import { PermissionCacheService } from '../../../shared/permission-cache/permission-cache.service'
import { RESOURCE_REGISTRY } from '../../../shared/permission/resource-registry'
import { TenantContext } from '../../../shared/tenant/tenant.context'
import { GrantService, SUBJECT_TYPES } from './grant.service'

/** 登录用户的最小形态（jwt.strategy 挂到 req.user 的就是 UserEntity） */
interface GrantRequestUser {
  id: string
  departIds?: string | null
  roles?: Array<{ id: string }> | null
  isPlatformAdmin?: number
}

class CreateGrantDto {
  @ApiProperty({ description: '主体类型：user / dept / position / role', enum: SUBJECT_TYPES })
  @IsIn(SUBJECT_TYPES as unknown as string[], { message: '主体类型只能是 user/dept/position/role' })
  subjectType: string

  @ApiProperty({ description: '主体 ID' })
  @IsNotEmpty({ message: '主体 ID 不能为空' })
  @IsString()
  subjectId: string

  @ApiProperty({ description: '权限点 ID（sys_permission.id）' })
  @IsNotEmpty({ message: '权限点不能为空' })
  @IsString()
  permissionId: string

  @ApiPropertyOptional({ description: '绑定的数据权限 ID（不传则不受规则约束）' })
  @IsOptional()
  @IsString()
  ruleId?: string | null

  @ApiPropertyOptional({ description: '过期时间（ISO 字符串），不传=永久' })
  @IsOptional()
  @IsDateString({}, { message: '过期时间必须是 ISO 日期字符串' })
  expireAt?: string | null

  @ApiPropertyOptional({ description: '授权理由（审计用）' })
  @IsOptional()
  @IsString()
  reason?: string | null
}

class UpdateGrantDto {
  @ApiPropertyOptional({ description: '绑定的数据权限 ID' })
  @IsOptional()
  @IsString()
  ruleId?: string | null

  @ApiPropertyOptional({ description: '过期时间（ISO 字符串）' })
  @IsOptional()
  @IsDateString({}, { message: '过期时间必须是 ISO 日期字符串' })
  expireAt?: string | null

  @ApiPropertyOptional({ description: '授权理由' })
  @IsOptional()
  @IsString()
  reason?: string | null

  @ApiPropertyOptional({ description: '状态：1正常 0停用' })
  @IsOptional()
  @IsIn([0, 1], { message: '状态只能是 0 或 1' })
  @Type(() => Number)
  status?: number
}

class CreateDataRuleDto {
  @ApiProperty({ description: '规则名称' })
  @IsNotEmpty({ message: '规则名称不能为空' })
  @IsString()
  name: string

  @ApiProperty({ description: '资源标识：来自后端资源注册表' })
  @IsNotEmpty({ message: '资源不能为空' })
  @IsIn(Object.keys(RESOURCE_REGISTRY), { message: '资源不在注册表中' })
  resource: string

  @ApiPropertyOptional({ description: '作用动作：all（默认，读写通用）/ read / write / delete', enum: DATA_ACTIONS })
  @IsOptional()
  @IsIn(DATA_ACTIONS as unknown as string[], { message: '动作只能是 all/read/write/delete' })
  action?: string

  @ApiProperty({ description: '过滤字段（实体属性名）' })
  @IsNotEmpty({ message: '过滤字段不能为空' })
  @IsString()
  ruleField: string

  @ApiProperty({ description: '运算符：来自后端枚举' })
  @IsNotEmpty({ message: '运算符不能为空' })
  @IsIn(SUPPORTED_OPERATORS as unknown as string[], { message: '不支持的运算符' })
  ruleOperator: string

  @ApiPropertyOptional({ description: '规则值，支持 $user.id / $user.deptIds' })
  @IsOptional()
  @IsString()
  ruleValue?: string | null

  @ApiPropertyOptional({ description: '效果：allow / deny' })
  @IsOptional()
  @IsIn(['allow', 'deny'])
  ruleEffect?: string

  @ApiPropertyOptional({ description: '优先级（数值小的 allow 先生效，0-9999）' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9999)
  @Type(() => Number)
  priority?: number
}

class PreviewDataRuleDto {
  @ApiProperty({ description: '资源标识' })
  @IsIn(Object.keys(RESOURCE_REGISTRY), { message: '资源不在注册表中' })
  resource: string

  @ApiPropertyOptional({ description: '过滤字段' })
  @IsOptional()
  @IsString()
  ruleField?: string

  @ApiProperty({ description: '运算符' })
  @IsIn(SUPPORTED_OPERATORS as unknown as string[], { message: '不支持的运算符' })
  ruleOperator: string

  @ApiPropertyOptional({ description: '规则值' })
  @IsOptional()
  @IsString()
  ruleValue?: string | null

  @ApiPropertyOptional({ description: '效果' })
  @IsOptional()
  @IsIn(['allow', 'deny'])
  ruleEffect?: string

  @ApiPropertyOptional({ description: '优先级' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9999)
  @Type(() => Number)
  priority?: number
}

class UpdateDataRuleDto {
  @ApiPropertyOptional({ description: '规则名称' })
  @IsOptional()
  @IsString()
  name?: string

  @ApiPropertyOptional({ description: '作用动作：all / read / write / delete', enum: DATA_ACTIONS })
  @IsOptional()
  @IsIn(DATA_ACTIONS as unknown as string[], { message: '动作只能是 all/read/write/delete' })
  action?: string

  @ApiPropertyOptional({ description: '过滤字段' })
  @IsOptional()
  @IsString()
  ruleField?: string

  @ApiPropertyOptional({ description: '运算符' })
  @IsOptional()
  @IsIn(SUPPORTED_OPERATORS as unknown as string[], { message: '不支持的运算符' })
  ruleOperator?: string

  @ApiPropertyOptional({ description: '规则值' })
  @IsOptional()
  @IsString()
  ruleValue?: string | null

  @ApiPropertyOptional({ description: '效果：allow / deny' })
  @IsOptional()
  @IsIn(['allow', 'deny'])
  ruleEffect?: string

  @ApiPropertyOptional({ description: '优先级（数值小的 allow 先生效，0-9999）' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(9999)
  @Type(() => Number)
  priority?: number

  @ApiPropertyOptional({ description: '状态：1正常 0停用' })
  @IsOptional()
  @IsIn([0, 1], { message: '状态只能是 0 或 1' })
  @Type(() => Number)
  status?: number
}

/**
 * 授权与数据权限接口
 *
 * 权限点设计：授权/规则属于「权限体系自身」的配置，写操作只有平台/租户管理员可用。
 * 刻意不新建菜单路由节点（前端页面后续再补），只挂按钮级权限，避免出现点进去 404 的空菜单。
 */
@ApiTags('授权与数据权限')
@ApiBearerAuth('jwt')
@Controller('v1')
export class GrantV1Controller {
  constructor(
    private readonly grantService: GrantService,
    private readonly permissionCache: PermissionCacheService
  ) {}

  /**
   * 委托边界：非平台管理员只能下发自己已经拥有的权限码，且平台级权限一律不可下发。
   * 否则任何拿到 system:grant:write 的租户管理员都能给自己/别人扩权，RBAC 基线形同虚设。
   */
  private async assertDelegation(user: GrantRequestUser, permissionId: string): Promise<void> {
    if (Number(user?.isPlatformAdmin ?? 0) === 1) return
    const permission = await this.grantService.describePermission(permissionId)
    const code = permission?.perms
    if (!code) return
    const platformPerms = await this.permissionCache.getPlatformPerms()
    if (platformPerms.has(code)) {
      throw new ForbiddenException('平台级权限不能通过例外授权下发')
    }
    const roles = user?.roles ?? []
    if (roles.length === 0) throw new ForbiddenException('无操作权限')
    const owned = await this.permissionCache.getRolesPerms(roles.map(role => role.id))
    const subject = await this.grantService.resolveSubject({
      id: user.id,
      departIds: user.departIds,
      roles
    })
    for (const perm of await this.grantService.getGrantedPerms(subject, TenantContext.filterTenantId())) {
      owned.add(perm)
    }
    if (!owned.has(code)) {
      throw new ForbiddenException(`只能授予自己已拥有的权限：${code}`)
    }
  }

  /* ---------------------------- 授权行 ---------------------------- */

  @ApiOperation({ summary: '授权列表', description: '需 system:grant:list' })
  @Perms('system:grant:list')
  @Get('grants')
  listGrants(
    @Query() query: { subjectType?: string; subjectId?: string; permissionId?: string }
  ) {
    return this.grantService.listGrants(query)
  }

  @ApiOperation({ summary: '新增授权', description: '需 system:grant:write' })
  @Perms('system:grant:write')
  @OperLog('授权')
  @Post('grants')
  async createGrant(@Body() dto: CreateGrantDto, @Req() req: { user: GrantRequestUser }) {
    await this.assertDelegation(req.user, dto.permissionId)
    return this.grantService.createGrant(dto, req.user?.id)
  }

  @ApiOperation({ summary: '修改授权', description: '需 system:grant:write' })
  @Perms('system:grant:write')
  @OperLog('授权')
  @Put('grants/:id')
  updateGrant(@Param('id') id: string, @Body() dto: UpdateGrantDto, @Req() req: { user: GrantRequestUser }) {
    return this.grantService.updateGrant(id, dto, req.user?.id)
  }

  @ApiOperation({ summary: '删除授权（软删，保留审计）', description: '需 system:grant:write' })
  @Perms('system:grant:write')
  @OperLog('授权')
  @Delete('grants/:id')
  async removeGrant(@Param('id') id: string, @Req() req: { user: GrantRequestUser }) {
    await this.grantService.removeGrant(id, req.user?.id)
    return { success: true }
  }

  /* ---------------------------- 数据规则 ---------------------------- */

  @ApiOperation({ summary: '清理主体/权限点已删除的孤儿授权', description: '需 system:grant:write' })
  @Perms('system:grant:write')
  @OperLog('清理孤儿授权')
  @Post('grants/cleanup-orphans')
  cleanupOrphans() {
    return this.grantService.cleanupOrphanGrants()
  }

  @ApiOperation({ summary: '用户最终功能权限（角色 ∪ 授权，带来源）', description: '需 system:grant:list' })
  @Perms('system:grant:list')
  @Get('grants/effective/:userId')
  effectivePermissions(@Param('userId') userId: string) {
    return this.grantService.listEffectivePermissions(userId)
  }

  @ApiOperation({ summary: '即将到期的例外授权', description: '需 system:grant:list' })
  @Perms('system:grant:list')
  @Get('grants/expiring')
  expiringGrants(@Query() query: { days?: string }) {
    const days = query.days ? Number(query.days) : 7
    return this.grantService.listExpiringGrants(Number.isFinite(days) ? days : 7)
  }

  @ApiOperation({ summary: '数据权限试运行（返回当前/命中行数）', description: '需 system:rule:list' })
  @Perms('system:rule:list')
  @Post('data-rules/preview')
  previewRule(@Body() dto: PreviewDataRuleDto, @Query() query: { userId?: string }) {
    return this.grantService.previewRule(dto, query.userId)
  }

  @ApiOperation({ summary: '数据权限可用资源列表', description: '需 system:rule:list；返回资源标识与可过滤字段' })
  @Perms('system:rule:list')
  @Get('data-rule-resources')
  listRuleResources() {
    return this.grantService.listResources()
  }

  @ApiOperation({ summary: '数据权限列表', description: '需 system:rule:list' })
  @Perms('system:rule:list')
  @Get('data-rules')
  listRules(@Query() query: { resource?: string }) {
    return this.grantService.listRules(query.resource)
  }

  @ApiOperation({ summary: '新增数据权限', description: '需 system:rule:write' })
  @Perms('system:rule:write')
  @OperLog('数据权限')
  @Post('data-rules')
  createRule(@Body() dto: CreateDataRuleDto, @Req() req: { user: GrantRequestUser }) {
    return this.grantService.createRule(dto, req.user?.id)
  }

  @ApiOperation({ summary: '修改数据权限', description: '需 system:rule:write' })
  @Perms('system:rule:write')
  @OperLog('数据权限')
  @Put('data-rules/:id')
  updateRule(@Param('id') id: string, @Body() dto: UpdateDataRuleDto, @Req() req: { user: GrantRequestUser }) {
    return this.grantService.updateRule(id, dto, req.user?.id)
  }

  @ApiOperation({ summary: '删除数据权限（被授权引用时拒绝）', description: '需 system:rule:write' })
  @Perms('system:rule:write')
  @OperLog('数据权限')
  @Delete('data-rules/:id')
  async removeRule(@Param('id') id: string) {
    await this.grantService.removeRule(id)
    return { success: true }
  }
}
