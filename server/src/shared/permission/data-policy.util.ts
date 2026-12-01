import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm'

/**
 * 数据规则 → QueryBuilder 条件（窄口径 ABAC 的翻译层）
 *
 * 安全约束（务必守住，否则就是 SQL 注入口）：
 * 1. **字段白名单**：rule_field 必须是调用方传入的实体列名集合里的值，
 *    绝不把库里的字符串直接拼进 SQL。白名单由各业务 service 声明（通常是实体列名）。
 * 2. **运算符枚举**：只认 SUPPORTED_OPERATORS 里的值，不支持任意表达式。
 * 3. **值全部参数化**：rule_value 一律走 setParameters，不做字符串拼接；
 *    in / not_in 的数组也走 :...name 展开。
 *
 * 与旧 data_scope 的关系：
 * - 命中规则（至少一条可用规则）→ 用规则生成条件，**不再**应用 data_scope；
 * - 一条规则都没有 → 返回 false，调用方回退 applyOwnerScope（存量行为完全不变）。
 *
 * 效果语义：
 * - allow 先按主体层级筛选：**个人 > 岗位 > 部门 > 角色**，只有最高层级参与（个人例外压过角色基线）；
 * - 同层级内再按 priority 分组：**数值最小的一组 OR**（其余 allow 不生效）；
 *   同优先级取并集，默认 100 时多条 allow 仍是 OR（存量行为不变）；
 * - deny 规则之间是 **AND NOT**（命中任意一条即被排除），deny 不受主体层级与 priority 影响，始终叠加：
 *   这是安全底线——个人的 allow 不能越过角色的 deny 开后门，个人想收紧可以自己加 deny。
 * - 只有 deny 没有 allow 时，视为「全量减去 deny 部分」。
 */
export interface PolicyActor {
  id: string
  isPlatformAdmin?: number
  /** 用户所属部门（sys_user_depart.dep_id） */
  deptIds?: string[] | null
}

/**
 * 主体层级：数值越大越具体、优先级越高。个人例外压过角色基线。
 * 同一用户可能同时命中多条不同主体的规则（角色 + 部门 + 个人），
 * allow 只取最高层级那一组，避免「角色给了宽松范围、个人收紧了却没生效」。
 */
export const SUBJECT_RANK: Record<string, number> = {
  role: 1,
  dept: 2,
  position: 3,
  user: 4
}

/** 规则的可执行形态（service 从库里查出来后裁剪成这个结构） */
export interface ResolvedRule {
  id: string
  ruleField: string
  ruleOperator: string
  ruleValue?: string | null
  ruleEffect: string
  /** 优先级：同层级 allow 之间比较，数值小的先生效；同值取并集。deny 不受此影响。 */
  priority?: number
  /** 主体层级：来自绑定的授权主体类型，数值大的覆盖数值小的 allow。缺省按角色基线(1)。 */
  subjectRank?: number
}

/** 支持的运算符：新增时同步补 switch 分支与前端下拉 */
export const SUPPORTED_OPERATORS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'like', 'self', 'dept'] as const
export type RuleOperator = (typeof SUPPORTED_OPERATORS)[number]

/**
 * 规则作用的动作维度：权限模型 主体×资源×动作×范围 里此前缺的一维。
 * - all：读写通用（存量规则的默认值，行为与改造前完全一致）
 * - read / write / delete：只对相应动作生效
 *
 * 解析优先级：动作精确匹配 > all 通用规则 > 角色 data_scope。
 * 参照 Odoo ir.rule（perm_read/perm_write/perm_unlink）与 Salesforce OWD（Public Read-Only）。
 */
export const DATA_ACTIONS = ['all', 'read', 'write', 'delete'] as const
export type DataAction = (typeof DATA_ACTIONS)[number]

/**
 * 按动作挑规则：通用规则(all)作基线，精确规则按效果叠加。
 *
 * 语义（修复「精确 deny 丢掉通用 allow」的提权漏洞）：
 * - 精确 allow 存在 → 覆盖通用 allow（表达「看全部、只改自己」）；
 * - 精确 allow 不存在 → 保留通用 allow，只把精确 deny 叠加进去
 *   （否则 all(allow,self) + write(deny) 在写路径会丢掉 self 约束，退化成全量可见）；
 * - deny 永远叠加：通用 deny + 精确 deny 都生效，不受 allow 覆盖影响。
 *
 * 兼容存量：只有 all 规则时各动作都命中；只有精确规则时 behavior 与原来一致。
 */
export function selectRulesByAction<T extends { action?: string | null; ruleEffect?: string | null }>(
  rules: T[],
  action: DataAction
): T[] {
  const general = rules.filter(rule => !rule.action || rule.action === 'all')
  const exact = rules.filter(rule => rule.action === action)
  if (exact.length === 0) return general

  const isDeny = (rule: T) => (rule as { ruleEffect?: string | null }).ruleEffect === 'deny'
  const exactAllow = exact.filter(rule => !isDeny(rule))
  const exactDeny = exact.filter(isDeny)
  const generalAllow = general.filter(rule => !isDeny(rule))
  const generalDeny = general.filter(isDeny)

  return [
    ...(exactAllow.length > 0 ? exactAllow : generalAllow),
    ...generalDeny,
    ...exactDeny
  ]
}

/** 上下文变量：规则值里可以引用当前用户，避免为每个人写一条规则 */
export const RULE_VARIABLE_USER_ID = '$user.id'
export const RULE_VARIABLE_USER_DEPT_IDS = '$user.deptIds'

const FIELD_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * 把规则集合应用到查询上
 *
 * @param qb            已注入租户条件的 QueryBuilder
 * @param alias         主表别名
 * @param rules         命中的规则（已按 priority 升序）
 * @param actor         当前用户
 * @param allowedFields 该资源允许被规则引用的实体列名（白名单）
 * @param ownerColumn   「self / dept」运算符使用的归属列，默认 createBy
 * @returns 是否应用了规则；false 表示调用方应回退旧的 data_scope 逻辑
 */
export function applyPolicyScope<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  alias: string,
  rules: ResolvedRule[] | null | undefined,
  actor: PolicyActor,
  allowedFields: string[],
  ownerColumn: string | null = 'createBy'
): boolean {
  const list = (rules ?? []).filter(rule => rule && rule.ruleField && rule.ruleOperator)
  if (list.length === 0) return false

  // allow 先按主体层级筛出最高的一组（个人 > 岗位 > 部门 > 角色），
  // 再在这一组里按 priority 取最小组：让个人例外真正压过角色基线。
  // 全部缺省（无 subjectRank）时层级相同，退化为原来的「按 priority 取最小组」，存量行为不变。
  const allows = list.filter(rule => rule.ruleEffect !== 'deny')
  const maxRank = allows.length > 0 ? Math.max(...allows.map(rule => rule.subjectRank ?? 1)) : null
  const topAllows = maxRank === null ? [] : allows.filter(rule => (rule.subjectRank ?? 1) === maxRank)
  const minPriority = topAllows.length > 0 ? Math.min(...topAllows.map(rule => rule.priority ?? 100)) : null

  const allowed = new Set(allowedFields)
  const params: Record<string, unknown> = {}
  const state = { seq: 0 }
  const allowSql: string[] = []
  const denySql: string[] = []

  for (const rule of list) {
    // deny 不受主体层级与 priority 影响，始终叠加；
    // allow 只取「最高主体层级 + 该层最小 priority」组。
    if (
      rule.ruleEffect !== 'deny' &&
      minPriority !== null &&
      ((rule.subjectRank ?? 1) !== maxRank || (rule.priority ?? 100) !== minPriority)
    ) {
      continue
    }
    const condition = buildCondition(rule, alias, actor, allowed, ownerColumn, params, state)
    if (!condition) continue
    if (rule.ruleEffect === 'deny') {
      denySql.push(condition)
    } else {
      allowSql.push(condition)
    }
  }

  // 规则全被白名单挡掉（脏数据 / 字段改名）：按「无可见数据」处理，宁可少看
  if (allowSql.length === 0 && denySql.length === 0) {
    qb.andWhere('1 = 0')
    return true
  }

  if (allowSql.length > 0) {
    qb.andWhere(`(${allowSql.join(' OR ')})`)
  }
  for (const deny of denySql) {
    qb.andWhere(`NOT (${deny})`)
  }
  if (Object.keys(params).length > 0) {
    qb.setParameters(params)
  }
  return true
}

/** 单条规则 → SQL 片段（参数写入 params）；不合法返回 null */
function buildCondition(
  rule: ResolvedRule,
  alias: string,
  actor: PolicyActor,
  allowedFields: Set<string>,
  ownerColumn: string | null,
  params: Record<string, unknown>,
  state: { seq: number }
): string | null {
  const operator = String(rule.ruleOperator).toLowerCase()
  if (!(SUPPORTED_OPERATORS as readonly string[]).includes(operator)) return null

  const column = resolveColumn(rule.ruleField, operator, allowedFields, ownerColumn)
  if (!column) return null

  const param = `__rule_p${++state.seq}`
  const target = `${alias}.${column}`
  const rawValue = rule.ruleValue ?? ''

  switch (operator) {
    case 'eq':
    case 'ne':
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const symbol = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }[operator]
      params[param] = resolveScalar(rawValue, actor)
      return `${target} ${symbol} :${param}`
    }
    case 'like':
      params[param] = `%${rawValue}%`
      return `${target} LIKE :${param}`
    case 'in':
    case 'not_in': {
      const values = splitValues(rawValue, actor)
      if (values.length === 0) return null
      params[param] = values
      return `${target} ${operator === 'not_in' ? 'NOT IN' : 'IN'} (:...${param})`
    }
    case 'self':
      params[param] = actor.id
      return `${target} = :${param}`
    case 'dept': {
      // 值留空 / $user.deptIds / $user.id 都表示「当前用户所在部门」；
      // 显式写部门 ID 列表时才按列表过滤
      const useSelfDepts =
        !rawValue.trim() || rawValue.trim() === RULE_VARIABLE_USER_DEPT_IDS || rawValue.trim() === RULE_VARIABLE_USER_ID
      const deptIds = useSelfDepts ? (actor.deptIds ?? []) : splitValues(rawValue, actor)
      if (deptIds.length === 0) return null
      params[param] = deptIds
      // 业务表没有 dept_id，用 EXISTS 反查归属人部门，与 owner-scope 同口径
      return `EXISTS (SELECT 1 FROM sys_user_depart __rule_ud WHERE __rule_ud.user_id = ${target} AND __rule_ud.dep_id IN (:...${param}))`
    }
    default:
      return null
  }
}

/** 字段校验：白名单 + 标识符格式；self/dept 固定落到归属列 */
function resolveColumn(field: string, operator: string, allowed: Set<string>, ownerColumn: string | null): string | null {
  if (operator === 'self' || operator === 'dept') {
    return ownerColumn && allowed.has(ownerColumn) ? ownerColumn : null
  }
  if (!field || !FIELD_PATTERN.test(field)) return null
  return allowed.has(field) ? field : null
}

/** 标量取值：支持 $user.id 变量 */
function resolveScalar(raw: string, actor: PolicyActor): string {
  const value = String(raw ?? '').trim()
  if (value === RULE_VARIABLE_USER_ID) return actor.id
  return value
}

/** 列表取值：支持 $user.deptIds，逗号分隔 */
function splitValues(raw: string, actor: PolicyActor): string[] {
  const value = String(raw ?? '').trim()
  const source = value === RULE_VARIABLE_USER_DEPT_IDS ? (actor.deptIds ?? []).join(',') : value
  return source
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
}
