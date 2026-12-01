import { BadRequestException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common'
import { InjectRepository } from '@nestjs/typeorm'
import { randomUUID } from 'node:crypto'
import { DataSource, In, Repository } from 'typeorm'

import { PermissionCacheService } from '../../../shared/permission-cache/permission-cache.service'
import { RedisService } from '../../../shared/redis/redis.service'
import { TenantContext } from '../../../shared/tenant/tenant.context'
import { tenantRawCondition, tenantWriteCondition } from '../../../shared/tenant/tenant-scope.util'
import {
  applyPolicyScope,
  selectRulesByAction,
  SUBJECT_RANK,
  SUPPORTED_OPERATORS,
  type DataAction,
  type PolicyActor,
  type ResolvedRule
} from '../../../shared/permission/data-policy.util'
import { RESOURCE_REGISTRY, resolveResourceFields, type ResourceOption } from '../../../shared/permission/resource-registry'
import { DataRuleEntity } from './entities/data-rule.entity'
import { GrantEntity } from './entities/grant.entity'

/** 主体上下文：从登录用户（req.user / UserEntity）里提取，供 grants 匹配 */
export interface GrantSubject extends PolicyActor {
  deptIds: string[]
  roleIds: string[]
  positionIds: string[]
}

/** 授权行可接受的主体类型 */
export const SUBJECT_TYPES = ['user', 'dept', 'position', 'role'] as const
export type SubjectType = (typeof SUBJECT_TYPES)[number]

/** Redis key：授权上下文（授权行 + 权限码）；写侧失效用 SCAN 匹配前缀 */
const GRANT_CONTEXT_PREFIX = 'grant:ctx:'
/** Redis key：用户在某资源某动作上命中的数据规则（v2 起带上主体层级，改 key 让旧缓存立即失效） */
const GRANT_RULE_PREFIX = 'grant:rule:v2:'
const TTL_SECONDS = 30

/** 主体类型 → 实体表（写死映射，绝不拿前端传值直接拼 SQL） */
const SUBJECT_TABLES: Record<SubjectType, string> = {
  user: 'sys_user',
  dept: 'sys_depart',
  position: 'sys_position',
  role: 'sys_role'
}

/** 授权上下文：授权行 + 权限码一起缓存，避免每个鉴权请求都回表查 sys_permission */
interface GrantContext {
  grants: GrantEntity[]
  perms: string[]
}

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

/**
 * 例外授权 + 数据规则服务
 *
 * 职责边界：
 * - 授权（sys_grant）：谁能额外拿到哪个权限点，可选绑定一条数据规则、可选过期时间；
 * - 规则（sys_data_rule）：一个资源上「哪些行可见」的可复用描述，由 data-policy.util 翻译成 SQL。
 *
 * 缓存策略与 AuthUserCache 同口径：进程内 30s，写路径（授权/规则变更）立刻清空。
 * 授权是低频写、高频读的数据，且 PermsGuard 在每个请求上都会用到，不缓存会成为热路径。
 */
@Injectable()
export class GrantService implements OnModuleInit {
  private static readonly TTL_MS = 30_000
  private readonly cache = new Map<string, CacheEntry<GrantContext>>()
  /** 数据规则缓存：列表/详情/写路径每请求都会取，命中后不再查 sys_data_rule */
  private readonly ruleCache = new Map<string, CacheEntry<ResolvedRule[]>>()
  /**
   * 成员关系短缓存：部门（sys_user_depart）与岗位（sys_user_post）一起取。
   * resolveSubject 在每个鉴权请求上都会跑，不能每次都查两张关联表。
   */
  private readonly membershipCache = new Map<
    string,
    CacheEntry<{ deptIds: string[]; positionIds: string[] }>
  >()
  private degradedLogged = false
  private readonly logger = new Logger(GrantService.name)

  constructor(
    @InjectRepository(GrantEntity) private readonly grantRepo: Repository<GrantEntity>,
    @InjectRepository(DataRuleEntity) private readonly ruleRepo: Repository<DataRuleEntity>,
    private readonly dataSource: DataSource,
    private readonly redis: RedisService,
    private readonly permissionCache: PermissionCacheService
  ) {}

  /**
   * 启动时自检资源注册表：新增业务模块只改注册表时，若实体未加载或归属列写错，
   * 以前要等用户配了规则才发现「查不到数据」。这里直接在启动日志里暴露。
   */
  onModuleInit(): void {
    for (const [code, definition] of Object.entries(RESOURCE_REGISTRY)) {
      const metadata = this.dataSource.entityMetadatas.find(
        item => item.tableName === code || item.name === code
      )
      if (!metadata) {
        this.logger.error(`资源注册表「${code}」找不到实体元数据，请检查实体是否已注册`)
        continue
      }
      if (definition.ownerColumn && !metadata.columns.some(column => column.propertyName === definition.ownerColumn)) {
        this.logger.error(
          `资源「${code}」的归属列「${definition.ownerColumn}」在实体中不存在，self/dept 规则将查不到数据`
        )
      }
    }
  }

  /** 用户部门/岗位关系变化时立刻失效（assignDepts 等写路径可调用） */
  invalidateMembership(userId: string): void {
    this.membershipCache.delete(userId)
  }

  /** Redis 不可用时只降级日志一次，不把授权判定变成单点故障 */
  private warnDegraded(error: unknown): void {
    if (this.degradedLogged) return
    this.degradedLogged = true
    this.logger.warn(`Redis 不可用，授权缓存降级为进程内：${(error as Error)?.message ?? error}`)
  }

  /* ============================ 判定侧 ============================ */

  /**
   * 从登录用户对象解析主体上下文
   *
   * 部门以 sys_user_depart 为准（唯一真相源）；sys_user.depart_ids 只是同步冗余，
   * 仅在该关联表为空的历史数据上兜底，避免冗余字段漂移造成部门授权静默失效。
   * 岗位来自 sys_user_post；两者一次查出并短缓存，避免每个鉴权请求多查两张表。
   */
  async resolveSubject(user: {
    id: string
    departIds?: string | null
    roles?: Array<{ id?: string }> | null
  }): Promise<GrantSubject> {
    const fallbackDeptIds = String(user.departIds ?? '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean)
    const roleIds = (user.roles ?? []).map(role => role.id).filter((id): id is string => !!id)
    const { deptIds, positionIds } = await this.loadMemberships(user.id, fallbackDeptIds)
    return { id: user.id, deptIds, roleIds, positionIds }
  }

  /** 该用户命中的有效授权（已过滤停用/软删/过期/租户） */
  async loadGrants(subject: GrantSubject, tenantId: number | null): Promise<GrantEntity[]> {
    return (await this.loadContext(subject, tenantId)).grants
  }

  /** 真正回表查授权行（只在缓存未命中时执行） */
  private async fetchGrants(subject: GrantSubject, tenantId: number | null): Promise<GrantEntity[]> {
    const qb = this.grantRepo
      .createQueryBuilder('g')
      .where('g.status = :status', { status: 1 })
      .andWhere('g.del_flag = :delFlag', { delFlag: 0 })
      // 过期行直接排除：不做定时清理，判定时忽略即可（expire_at 为空 = 永久）
      .andWhere('(g.expire_at IS NULL OR g.expire_at > :now)', { now: new Date() })

    if (tenantId !== null) {
      // 平台共享授权（tenant_id=0）对所有租户生效；租户自己的授权只在本租户生效
      qb.andWhere('(g.tenant_id = 0 OR g.tenant_id = :tenantId)', { tenantId })
    }

    // 主体匹配：user 直授 ∪ dept ∪ role ∪ position，四路 OR
    const ors: string[] = ['(g.subject_type = :subjectUser AND g.subject_id = :userId)']
    const params: Record<string, unknown> = { subjectUser: 'user', userId: subject.id }
    if (subject.deptIds.length > 0) {
      ors.push('(g.subject_type = :subjectDept AND g.subject_id IN (:...deptIds))')
      params.subjectDept = 'dept'
      params.deptIds = subject.deptIds
    }
    if (subject.roleIds.length > 0) {
      ors.push('(g.subject_type = :subjectRole AND g.subject_id IN (:...roleIds))')
      params.subjectRole = 'role'
      params.roleIds = subject.roleIds
    }
    if (subject.positionIds.length > 0) {
      ors.push('(g.subject_type = :subjectPosition AND g.subject_id IN (:...positionIds))')
      params.subjectPosition = 'position'
      params.positionIds = subject.positionIds
    }
    qb.andWhere(`(${ors.join(' OR ')})`, params)

    return qb.getMany()
  }

  /**
   * 授权上下文：授权行 + 权限码一起装载。
   *
   * Redis 优先（多实例写侧失效一致），进程内缓存兜底（Redis 未启用时行为与原来一致）。
   * 权限码与授权行同缓存，解决「命中 grant 缓存后每个请求仍查一次 sys_permission」的热路径问题。
   */
  private async loadContext(subject: GrantSubject, tenantId: number | null): Promise<GrantContext> {
    const key = `${tenantId ?? 'platform'}:${subject.id}`
    const memory = this.cache.get(key)
    if (memory && memory.expiresAt > Date.now()) return memory.value

    const client = this.redis.client
    if (client) {
      try {
        const raw = await client.get(GRANT_CONTEXT_PREFIX + key)
        if (raw) {
          const value = this.reviveContext(JSON.parse(raw) as GrantContext)
          this.setCache(key, value)
          return value
        }
      } catch (error) {
        this.warnDegraded(error)
      }
    }

    const grants = await this.fetchGrants(subject, tenantId)
    const value: GrantContext = { grants, perms: await this.fetchPerms(grants) }
    this.setCache(key, value)
    if (client) {
      try {
        await client.setex(GRANT_CONTEXT_PREFIX + key, TTL_SECONDS, JSON.stringify(value))
      } catch (error) {
        this.warnDegraded(error)
      }
    }
    return value
  }

  /** JSON 反序列化后恢复 Date 类型，避免调用方拿到字符串 */
  private reviveContext(raw: GrantContext): GrantContext {
    const grants = (raw.grants ?? []).map(grant => ({
      ...grant,
      expireAt: grant.expireAt ? new Date(grant.expireAt) : null,
      createTime: grant.createTime ? new Date(grant.createTime) : undefined,
      updateTime: grant.updateTime ? new Date(grant.updateTime) : undefined
    })) as GrantEntity[]
    return { grants, perms: raw.perms ?? [] }
  }

  /** 权限点 ID → perms 字符串，按有效授权行取并集 */
  private async fetchPerms(grants: GrantEntity[]): Promise<string[]> {
    const permissionIds = [...new Set(grants.filter(g => g.ruleEffect !== 'deny').map(g => g.permissionId).filter(Boolean))]
    if (permissionIds.length === 0) return []
    const rows = await this.dataSource
      .createQueryBuilder()
      .select('p.perms', 'perms')
      .from('sys_permission', 'p')
      .where('p.id IN (:...permissionIds)', { permissionIds })
      .andWhere("p.status = '1'")
      .andWhere('p.del_flag = 0')
      .getRawMany<{ perms: string | null }>()
    return [...new Set(rows.map(row => row.perms).filter((perm): perm is string => !!perm))]
  }

  /**
   * 授权带来的功能权限码（perms 字符串），与角色权限取并集后交给 PermsGuard
   *
   * 刻意只返回 perms 字符串而不是权限点对象：守卫和 /auth/permissions 都按
   * 「权限码集合」工作，返回同构数据可以让调用方零改动地合并两路来源。
   */
  async getGrantedPerms(subject: GrantSubject, tenantId: number | null): Promise<string[]> {
    return (await this.loadContext(subject, tenantId)).perms
  }

  /**
   * 该用户在某资源、某动作上命中的数据规则（已按优先级升序）
   *
   * 只有绑定了 rule_id 的授权才算数；没有任何规则时返回空数组，
   * 业务层据此回退旧的 data_scope 逻辑（存量行为不变）。
   *
   * 动作解析：精确匹配（read/write/delete）优先；没有精确规则才回退 all 通用规则。
   * 这样存量的 all 规则行为完全不变，而底座已经具备「看本部门、只改自己」的表达力。
   */
  async getRules(
    subject: GrantSubject,
    resource: string,
    tenantId: number | null,
    action: DataAction = 'all'
  ): Promise<ResolvedRule[]> {
    const key = `${tenantId ?? 'platform'}:${subject.id}:${resource}:${action}`
    const memory = this.ruleCache.get(key)
    if (memory && memory.expiresAt > Date.now()) return memory.value

    const client = this.redis.client
    if (client) {
      try {
        const raw = await client.get(GRANT_RULE_PREFIX + key)
        if (raw) {
          const value = JSON.parse(raw) as ResolvedRule[]
          this.setRuleCache(key, value)
          return value
        }
      } catch (error) {
        this.warnDegraded(error)
      }
    }

    const grants = await this.loadGrants(subject, tenantId)
    // 同一条规则可能同时挂在角色和个人上：取最具体的主体层级，
    // 否则个人绑定的规则会被角色那一条的低层级「稀释」掉。
    const rankByRuleId = new Map<string, number>()
    for (const grant of grants) {
      if (!grant.ruleId) continue
      const rank = SUBJECT_RANK[grant.subjectType] ?? 1
      rankByRuleId.set(grant.ruleId, Math.max(rank, rankByRuleId.get(grant.ruleId) ?? 0))
    }
    const ruleIds = [...rankByRuleId.keys()]
    const resolved: ResolvedRule[] = []
    if (ruleIds.length > 0) {
      const rules = await this.ruleRepo.find({
        where: { id: In(ruleIds), resource, status: 1, delFlag: 0 },
        order: { priority: 'ASC' }
      })
      // 通用规则 + 精确规则按效果叠加（selectRulesByAction 定义见 data-policy.util）
      const effective = selectRulesByAction(rules, action)
      resolved.push(
        ...effective.map(rule => ({
          id: rule.id,
          ruleField: rule.ruleField,
          ruleOperator: rule.ruleOperator,
          ruleValue: rule.ruleValue,
          ruleEffect: rule.ruleEffect,
          priority: rule.priority,
          subjectRank: rankByRuleId.get(rule.id) ?? 1
        }))
      )
    }

    this.setRuleCache(key, resolved)
    if (client) {
      try {
        await client.setex(GRANT_RULE_PREFIX + key, TTL_SECONDS, JSON.stringify(resolved))
      } catch (error) {
        this.warnDegraded(error)
      }
    }
    return resolved
  }

  /**
   * 业务查询用的便捷入口：从 req.user 直接解析主体并取规则
   *
   * 业务 service 不持有 position/role 的完整上下文，交给这里补齐，
   * 避免每个模块重复写一遍 resolveSubject。
   */
  async getRulesForUser(
    user: { id: string; departIds?: string | null; roles?: Array<{ id?: string }> | null },
    resource: string,
    action: DataAction = 'all'
  ): Promise<ResolvedRule[]> {
    const subject = await this.resolveSubject(user)
    return this.getRules(subject, resource, TenantContext.filterTenantId(), action)
  }

  /**
   * 孤儿授权巡检：主体或权限点被删除后，把仍指向它们的授权行软删。
   * 由角色/部门/岗位/菜单的删除路径调用，避免权限配置界面残留「点了没用」的死授权。
   */
  async cleanupOrphanGrants(): Promise<{ removed: number }> {
    const grants = await this.grantRepo.find({ where: { delFlag: 0 } })
    let removed = 0
    for (const grant of grants) {
      const permission = await this.dataSource
        .createQueryBuilder()
        .select('p.id', 'id')
        .from('sys_permission', 'p')
        .where('p.id = :id', { id: grant.permissionId })
        .getRawOne<{ id: string }>()
      const table = SUBJECT_TABLES[grant.subjectType as SubjectType]
      const subject = table
        ? await this.dataSource
            .createQueryBuilder()
            .select('t.id', 'id')
            .from(table, 't')
            .where('t.id = :id', { id: grant.subjectId })
            .getRawOne<{ id: string }>()
        : null
      if (permission && subject) continue
      grant.delFlag = 1
      grant.updateTime = new Date()
      await this.grantRepo.save(grant)
      removed++
    }
    if (removed > 0) await this.clearCache()
    return { removed }
  }

  /** 权限点信息，供「只能授予自己已有权限」的委托校验使用 */
  async describePermission(id: string): Promise<{ perms: string | null; scope: string | null } | null> {
    const row = await this.dataSource
      .createQueryBuilder()
      .select('p.perms', 'perms')
      .addSelect('p.scope', 'scope')
      .from('sys_permission', 'p')
      .where('p.id = :id', { id })
      .andWhere('p.del_flag = 0')
      .getRawOne<{ perms: string | null; scope: string | null }>()
    return row ?? null
  }

  /* ============================ 授权管理 ============================ */

  async listGrants(filter: { subjectType?: string; subjectId?: string; permissionId?: string }): Promise<GrantEntity[]> {
    const qb = this.grantRepo.createQueryBuilder('g').where('g.del_flag = 0')
    this.applyTenant(qb)
    if (filter.subjectType) qb.andWhere('g.subject_type = :subjectType', { subjectType: filter.subjectType })
    if (filter.subjectId) qb.andWhere('g.subject_id = :subjectId', { subjectId: filter.subjectId })
    if (filter.permissionId) qb.andWhere('g.permission_id = :permissionId', { permissionId: filter.permissionId })
    return qb.orderBy('g.create_time', 'DESC').getMany()
  }

  /** 写路径取授权：严格按当前租户收窄，不含平台共享行（否则租户可改平台授权） */
  private async findGrantForWrite(id: string): Promise<GrantEntity> {
    const condition = tenantWriteCondition('g.tenant_id')
    const qb = this.grantRepo
      .createQueryBuilder('g')
      .where('g.id = :id', { id })
      .andWhere('g.del_flag = 0')
    if (condition) qb.andWhere(condition.clause, condition.params)
    const grant = await qb.getOne()
    if (!grant) throw new NotFoundException('授权不存在')
    return grant
  }

  /** 写路径取规则：同上 */
  private async findRuleForWrite(id: string): Promise<DataRuleEntity> {
    const condition = tenantWriteCondition('r.tenant_id')
    const qb = this.ruleRepo
      .createQueryBuilder('r')
      .where('r.id = :id', { id })
      .andWhere('r.del_flag = 0')
    if (condition) qb.andWhere(condition.clause, condition.params)
    const rule = await qb.getOne()
    if (!rule) throw new NotFoundException('规则不存在')
    return rule
  }

  /** 校验主体 / 权限点 / 数据规则引用真实存在且同租户，避免脏数据与跨租户绑定 */
  private async assertGrantRefs(dto: {
    subjectType: string
    subjectId: string
    permissionId: string
    ruleId?: string | null
  }): Promise<void> {
    this.assertSubjectType(dto.subjectType)
    const table = SUBJECT_TABLES[dto.subjectType as SubjectType]
    const subject = await this.dataSource
      .createQueryBuilder()
      .select('t.id', 'id')
      .from(table, 't')
      .where('t.id = :id', { id: dto.subjectId })
      .getRawOne<{ id: string }>()
    if (!subject) throw new BadRequestException(`授权主体不存在：${dto.subjectId}`)

    const permission = await this.dataSource
      .createQueryBuilder()
      .select('p.id', 'id')
      .from('sys_permission', 'p')
      .where('p.id = :id', { id: dto.permissionId })
      .andWhere('p.del_flag = 0')
      .getRawOne<{ id: string }>()
    if (!permission) throw new BadRequestException(`权限点不存在：${dto.permissionId}`)

    if (dto.ruleId) {
      const rule = await this.ruleRepo.findOne({ where: { id: dto.ruleId, delFlag: 0 } })
      if (!rule) throw new BadRequestException(`数据权限不存在：${dto.ruleId}`)
      const ruleTenant = Number(rule.tenantId ?? 0)
      const currentTenant = this.writeTenantId()
      if (ruleTenant !== 0 && ruleTenant !== currentTenant) {
        throw new BadRequestException('数据权限不属于当前租户')
      }
    }
  }

  /** 规则字段/运算符必须在注册表白名单内；无归属列的资源禁止 self/dept */
  private assertRuleInput(input: { resource: string; ruleField?: string; ruleOperator?: string }): void {
    const definition = RESOURCE_REGISTRY[input.resource]
    if (!definition) throw new BadRequestException(`不支持的资源：${input.resource}`)
    const operator = input.ruleOperator
    if (operator && !(SUPPORTED_OPERATORS as readonly string[]).includes(operator)) {
      throw new BadRequestException(`不支持的运算符：${operator}`)
    }
    if (operator && (operator === 'self' || operator === 'dept') && !definition.ownerColumn) {
      throw new BadRequestException(`资源「${definition.label}」没有归属列，不能使用「${operator}」规则`)
    }
    if (input.ruleField && operator !== 'self' && operator !== 'dept') {
      const fields = this.listResources().find(item => item.code === input.resource)?.fields ?? []
      if (!fields.includes(input.ruleField)) {
        throw new BadRequestException(`字段「${input.ruleField}」不是资源「${definition.label}」的有效字段`)
      }
    }
  }

  async createGrant(
    dto: {
      subjectType: string
      subjectId: string
      permissionId: string
      ruleId?: string | null
      expireAt?: string | null
      reason?: string | null
    },
    operatorId?: string
  ): Promise<GrantEntity> {
    this.assertSubjectType(dto.subjectType)
    await this.assertGrantRefs(dto)
    // 同一主体 + 权限点只允许一条有效授权，避免重复行让审计看不出「到底给了几次」
    const existing = await this.grantRepo.findOne({
      where: {
        subjectType: dto.subjectType,
        subjectId: dto.subjectId,
        permissionId: dto.permissionId,
        tenantId: this.writeTenantId(),
        delFlag: 0
      }
    })
    if (existing) {
      throw new BadRequestException('该主体已有此权限点的授权，请直接修改现有授权')
    }

    const entity = this.grantRepo.create({
      id: randomUUID().replace(/-/g, ''),
      tenantId: this.writeTenantId(),
      subjectType: dto.subjectType,
      subjectId: dto.subjectId,
      permissionId: dto.permissionId,
      ruleId: dto.ruleId ?? null,
      ruleEffect: 'allow',
      expireAt: dto.expireAt ? new Date(dto.expireAt) : null,
      reason: dto.reason ?? null,
      status: 1,
      delFlag: 0,
      grantBy: operatorId,
      createTime: new Date()
    })
    const saved = await this.grantRepo.save(entity)
    await this.clearCache()
    return saved
  }

  async updateGrant(
    id: string,
    dto: { ruleId?: string | null; expireAt?: string | null; reason?: string | null; status?: number },
    operatorId?: string
  ): Promise<GrantEntity> {
    const grant = await this.findGrantForWrite(id)
    if (dto.ruleId !== undefined) {
      if (dto.ruleId) {
        const rule = await this.ruleRepo.findOne({ where: { id: dto.ruleId, delFlag: 0 } })
        if (!rule) throw new BadRequestException(`数据权限不存在：${dto.ruleId}`)
        const ruleTenant = Number(rule.tenantId ?? 0)
        if (ruleTenant !== 0 && ruleTenant !== this.writeTenantId()) {
          throw new BadRequestException('数据权限不属于当前租户')
        }
      }
      grant.ruleId = dto.ruleId
    }
    if (dto.expireAt !== undefined) grant.expireAt = dto.expireAt ? new Date(dto.expireAt) : null
    if (dto.reason !== undefined) grant.reason = dto.reason
    if (dto.status !== undefined) grant.status = dto.status
    grant.updateTime = new Date()
    // grantBy 是「最初授权人」，不能被后续修改覆盖；修改人单独记 updateBy + 名字快照
    if (operatorId) {
      grant.updateBy = operatorId
      grant.updateByName = TenantContext.displayName() ?? undefined
    }
    const saved = await this.grantRepo.save(grant)
    await this.clearCache()
    return saved
  }

  /** 软删：保留行用于审计（谁在什么时候给谁开过、为什么收回） */
  async removeGrant(id: string, operatorId?: string): Promise<void> {
    const grant = await this.findGrantForWrite(id)
    grant.delFlag = 1
    grant.updateTime = new Date()
    if (operatorId) {
      grant.updateBy = operatorId
      grant.updateByName = TenantContext.displayName() ?? undefined
    }
    await this.grantRepo.save(grant)
    await this.clearCache()
  }

  /* ============================ 规则管理 ============================ */

  /** 可用资源列表（供前端下拉）：资源标识 / 展示名 / 归属列 / 可过滤字段 */
  listResources(): ResourceOption[] {
    const findMetadata = (resource: string) =>
      this.dataSource.entityMetadatas.find(meta => meta.tableName === resource || meta.name === resource)
    return Object.entries(RESOURCE_REGISTRY).map(([code, definition]) => ({
      code,
      label: definition.label,
      ownerColumn: definition.ownerColumn,
      fields: resolveResourceFields(findMetadata, code)
    }))
  }

  async listRules(resource?: string): Promise<DataRuleEntity[]> {
    const qb = this.ruleRepo.createQueryBuilder('r').where('r.del_flag = 0')
    this.applyTenant(qb)
    if (resource) qb.andWhere('r.resource = :resource', { resource })
    return qb.orderBy('r.priority', 'ASC').addOrderBy('r.create_time', 'DESC').getMany()
  }

  async createRule(
    dto: {
      name: string
      resource: string
      action?: string
      ruleField: string
      ruleOperator: string
      ruleValue?: string | null
      ruleEffect?: string
      priority?: number
    },
    operatorId?: string
  ): Promise<DataRuleEntity> {
    this.assertRuleInput(dto)
    const entity = this.ruleRepo.create({
      id: randomUUID().replace(/-/g, ''),
      tenantId: this.writeTenantId(),
      name: dto.name,
      resource: dto.resource,
      action: dto.action ?? 'all',
      ruleField: dto.ruleField,
      ruleOperator: dto.ruleOperator,
      ruleValue: dto.ruleValue ?? null,
      ruleEffect: dto.ruleEffect === 'deny' ? 'deny' : 'allow',
      priority: dto.priority ?? 100,
      status: 1,
      delFlag: 0,
      createBy: operatorId,
      createTime: new Date()
    })
    const saved = await this.ruleRepo.save(entity)
    await this.clearCache()
    return saved
  }

  async updateRule(
    id: string,
    dto: {
      name?: string
      action?: string
      ruleField?: string
      ruleOperator?: string
      ruleValue?: string | null
      ruleEffect?: string
      priority?: number
      status?: number
    },
    operatorId?: string
  ): Promise<DataRuleEntity> {
    const rule = await this.findRuleForWrite(id)
    this.assertRuleInput({
      resource: rule.resource,
      ruleField: dto.ruleField ?? rule.ruleField,
      ruleOperator: dto.ruleOperator ?? rule.ruleOperator
    })
    if (dto.name !== undefined) rule.name = dto.name
    if (dto.action !== undefined) rule.action = dto.action
    if (dto.ruleField !== undefined) rule.ruleField = dto.ruleField
    if (dto.ruleOperator !== undefined) rule.ruleOperator = dto.ruleOperator
    if (dto.ruleValue !== undefined) rule.ruleValue = dto.ruleValue
    if (dto.ruleEffect !== undefined) rule.ruleEffect = dto.ruleEffect === 'deny' ? 'deny' : 'allow'
    if (dto.priority !== undefined) rule.priority = dto.priority
    if (dto.status !== undefined) rule.status = dto.status
    rule.updateBy = operatorId
    rule.updateTime = new Date()
    const saved = await this.ruleRepo.save(rule)
    await this.clearCache()
    return saved
  }

  async removeRule(id: string): Promise<void> {
    const rule = await this.findRuleForWrite(id)
    // 被授权引用时不允许直接删，否则授权会静默退化成 data_scope 兜底（可见范围突然变化）
    const used = await this.grantRepo.count({ where: { ruleId: id, delFlag: 0 } })
    if (used > 0) {
      throw new BadRequestException(`该规则仍被 ${used} 条授权引用，请先解除绑定`)
    }
    rule.delFlag = 1
    rule.updateTime = new Date()
    await this.ruleRepo.save(rule)
    await this.clearCache()
  }

  /**
   * 用户的最终功能权限视图：角色 ∪ 例外授权，并标明每项来源。
   * 授权管理页只展示例外行，用户看不出「到底最终有什么」——这里给一页式答案。
   */
  async listEffectivePermissions(
    userId: string
  ): Promise<Array<{ code: string; name: string; source: 'role' | 'grant' | 'both' }>> {
    const user = await this.dataSource
      .createQueryBuilder()
      .select('u.id', 'id')
      .addSelect('u.depart_ids', 'departIds')
      .from('sys_user', 'u')
      .where('u.id = :id', { id: userId })
      .andWhere('u.del_flag = 0')
      .getRawOne<{ id: string; departIds: string | null }>()
    if (!user) throw new NotFoundException('用户不存在')

    const roleRows = await this.dataSource
      .createQueryBuilder()
      .select('r.id', 'id')
      .from('sys_role', 'r')
      .innerJoin('sys_user_role', 'ur', 'ur.role_id = r.id')
      .where('ur.user_id = :userId', { userId })
      // sys_role 是硬删除表，没有 del_flag 列；停用角色(1)仍参与权限，与其它写入口同口径
      .andWhere('r.status = 1')
      .getRawMany<{ id: string }>()
    const roles = roleRows.map(row => ({ id: row.id }))
    const subject = await this.resolveSubject({ id: userId, departIds: user.departIds, roles })
    const rolePerms = await this.permissionCache.getRolesPerms(roles.map(role => role.id))
    const grantedPerms = await this.getGrantedPerms(subject, TenantContext.filterTenantId())
    const roleSet = new Set(rolePerms)
    const grantSet = new Set(grantedPerms)
    const codes = [...new Set([...rolePerms, ...grantedPerms])]
    if (codes.length === 0) return []
    const permRows = await this.dataSource
      .createQueryBuilder()
      .select('p.perms', 'perms')
      .addSelect('p.name', 'name')
      .from('sys_permission', 'p')
      .where('p.perms IN (:...codes)', { codes })
      .andWhere('p.del_flag = 0')
      .getRawMany<{ perms: string; name: string }>()
    return permRows.map(row => ({
      code: row.perms,
      name: row.name || row.perms,
      source:
        roleSet.has(row.perms) && grantSet.has(row.perms)
          ? 'both'
          : grantSet.has(row.perms)
            ? 'grant'
            : 'role'
    }))
  }

  /** 即将到期的例外授权（默认 7 天），用于配置页提醒续期 */
  async listExpiringGrants(days = 7): Promise<GrantEntity[]> {
    const now = new Date()
    const end = new Date(now.getTime() + Math.max(1, days) * 24 * 3600 * 1000)
    const qb = this.grantRepo
      .createQueryBuilder('g')
      .where('g.del_flag = 0')
      .andWhere('g.status = 1')
      .andWhere('g.expire_at IS NOT NULL')
      .andWhere('g.expire_at > :now', { now })
      .andWhere('g.expire_at <= :end', { end })
    this.applyTenant(qb)
    return qb.orderBy('g.expire_at', 'ASC').getMany()
  }

  /**
   * 规则试运行：不保存，直接返回「当前可见行数 / 应用规则后的行数」。
   * 用同一个 applyPolicyScope 翻译层，保证预览结果与实际查询一致。
   */
  async previewRule(
    input: { resource: string; ruleField?: string; ruleOperator: string; ruleValue?: string | null; ruleEffect?: string; priority?: number },
    actorUserId?: string
  ): Promise<{ total: number; matched: number }> {
    this.assertRuleInput(input)
    const metadata = this.dataSource.entityMetadatas.find(
      item => item.tableName === input.resource || item.name === input.resource
    )
    if (!metadata) throw new BadRequestException(`资源「${input.resource}」的实体元数据不存在`)

    const repository = this.dataSource.getRepository(metadata.target)
    const qb = repository.createQueryBuilder('entity')
    const tenant = tenantRawCondition('entity.tenant_id')
    if (tenant) qb.andWhere(tenant.clause, tenant.params)
    if (metadata.columns.some(column => column.propertyName === 'delFlag')) {
      qb.andWhere('entity.del_flag = 0')
    }
    const total = await qb.getCount()

    const userId = actorUserId ?? TenantContext.userId() ?? ''
    const subject = userId ? await this.resolveSubject({ id: userId }) : null
    const definition = RESOURCE_REGISTRY[input.resource]
    const previewRule: ResolvedRule = {
      id: 'preview',
      ruleField: input.ruleField || definition.ownerColumn || 'id',
      ruleOperator: input.ruleOperator,
      ruleValue: input.ruleValue ?? null,
      ruleEffect: input.ruleEffect === 'deny' ? 'deny' : 'allow',
      priority: input.priority ?? 100
    }
    applyPolicyScope(
      qb,
      'entity',
      [previewRule],
      { id: userId, deptIds: subject?.deptIds ?? [] },
      resolveResourceFields(_resource => metadata, input.resource),
      definition.ownerColumn
    )
    return { total, matched: await qb.getCount() }
  }

  /* ============================ 内部 ============================ */

  /** 当前写入租户：平台视角（null）落 0，与项目其他表的租户语义一致 */
  private writeTenantId(): number {
    return TenantContext.filterTenantId() ?? 0
  }

  /** 列表查询的租户收窄：平台共享（0）+ 当前租户 */
  private applyTenant(qb: { andWhere: (sql: string, params?: object) => unknown }): void {
    const tenantId = TenantContext.filterTenantId()
    if (tenantId === null) return
    qb.andWhere('(tenant_id = 0 OR tenant_id = :tenantId)', { tenantId })
  }

  private assertSubjectType(type: string): void {
    if (!(SUBJECT_TYPES as readonly string[]).includes(type)) {
      throw new BadRequestException(`不支持的主体类型：${type}`)
    }
  }

  private async loadMemberships(
    userId: string,
    fallbackDeptIds: string[]
  ): Promise<{ deptIds: string[]; positionIds: string[] }> {
    const cached = this.membershipCache.get(userId)
    if (cached && cached.expiresAt > Date.now()) return cached.value

    const [deptRows, postRows] = await Promise.all([
      this.dataSource
        .createQueryBuilder()
        .select('ud.dep_id', 'deptId')
        .from('sys_user_depart', 'ud')
        .where('ud.user_id = :userId', { userId })
        .getRawMany<{ deptId: string }>(),
      this.dataSource
        .createQueryBuilder()
        .select('up.post_id', 'postId')
        .from('sys_user_post', 'up')
        .where('up.user_id = :userId', { userId })
        .getRawMany<{ postId: string }>()
    ])
    const tableDeptIds = deptRows.map(row => row.deptId).filter(Boolean)
    const value = {
      deptIds: tableDeptIds.length > 0 ? tableDeptIds : fallbackDeptIds,
      positionIds: postRows.map(row => row.postId).filter(Boolean)
    }
    if (this.membershipCache.size > 2000) {
      const now = Date.now()
      for (const [key, entry] of this.membershipCache) {
        if (entry.expiresAt <= now) this.membershipCache.delete(key)
      }
    }
    this.membershipCache.set(userId, { value, expiresAt: Date.now() + GrantService.TTL_MS })
    return value
  }

  private setCache(key: string, value: GrantContext): void {
    if (this.cache.size > 2000) {
      const now = Date.now()
      for (const [entryKey, entry] of this.cache) {
        if (entry.expiresAt <= now) this.cache.delete(entryKey)
      }
    }
    this.cache.set(key, { value, expiresAt: Date.now() + GrantService.TTL_MS })
  }

  private setRuleCache(key: string, value: ResolvedRule[]): void {
    if (this.ruleCache.size > 2000) {
      const now = Date.now()
      for (const [entryKey, entry] of this.ruleCache) {
        if (entry.expiresAt <= now) this.ruleCache.delete(entryKey)
      }
    }
    this.ruleCache.set(key, { value, expiresAt: Date.now() + GrantService.TTL_MS })
  }

  /**
   * 授权/规则变化后清空：进程内 + Redis 一起清，保证多实例下降权即时生效。
   * 用 SCAN 而不是 KEYS，避免阻塞 Redis 主线程。
   */
  async clearCache(): Promise<void> {
    this.cache.clear()
    this.ruleCache.clear()
    const client = this.redis.client
    if (!client) return
    try {
      for (const pattern of [`${GRANT_CONTEXT_PREFIX}*`, `${GRANT_RULE_PREFIX}*`]) {
        let cursor = '0'
        do {
          const [next, keys] = await client.scan(cursor, 'MATCH', pattern, 'COUNT', 200)
          cursor = next
          if (keys.length > 0) await client.del(...keys)
        } while (cursor !== '0')
      }
    } catch (error) {
      this.warnDegraded(error)
    }
  }
}
