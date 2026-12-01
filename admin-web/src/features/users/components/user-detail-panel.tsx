import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Skeleton } from '@/components/ui/skeleton'
import { hasPermission } from '@/lib/auth'
import { withOperationLog } from '@/features/system/log/api'
import { toast } from 'sonner'
import { toastError } from '@/lib/toast-error'
import {
  MoreHorizontal,
  Pencil,
  KeyRound,
  ShieldBan,
  ShieldCheck,
  UserX,
  LogIn,
  CircleX,
  LogOut,
  Unlock,
  Droplets,
  RefreshCcw,
  UserCog,
  BadgeCheck,
  Trash2
} from 'lucide-react'
import { fetchMenus, type Menu } from '@/features/system/menu/api'
import { fetchDataRules, type DataRule } from '@/features/system/data-rule/api'
import { fetchRoleMenuIds, fetchRoleOptions, type Role } from '@/features/system/role/api'
import {
  createGrant,
  deleteGrant,
  fetchEffectivePermissions,
  fetchExpiringGrants,
  fetchGrants,
  updateGrant,
  type EffectivePermission,
  type Grant,
  type GrantWritePayload
} from '@/features/system/grant/api'
import { GrantFormDialog, type GrantFormMode } from '@/features/system/grant/components/grant-form-dialog'
import { fetchOnlineUsers, type OnlineUser } from '@/features/ops/online/api'
import {
  assignUserSuperviseDepts,
  fetchBackendDepts,
  fetchUserSuperviseDepts,
  cancelledBadge,
  clearUserPermissionCache,
  employmentStatusMap,
  fetchUserDetail,
  resetUserAvatar,
  userStatusMap,
  type User
} from '../api'
import { UserActivityLog } from './user-activity-log'
import { DeptCheckTree, type DeptOption } from './dept-check-tree'
import { MenuGrantTree, type MenuGrantChanges } from './menu-grant-tree'

const TABS = [
  { value: 'basic', label: '基本信息' },
  { value: 'permission', label: '权限配置' }
] as const

const SEX_LABELS: Record<number, string> = { 0: '未知', 1: '男', 2: '女' }

interface UserDetailPanelProps {
  user: User | null
  refreshToken: number
  /** 租户特性开关：监管部门能力可按租户关闭（与列表页口径一致） */
  superviseDeptEnabled: boolean
  onEdit: (user: User) => void
  onResetPassword: (user: User) => void
  onStatus: (target: { user: User; next: 1 | 2 } | null) => void
  onEmployment: (target: { user: User; next: 1 | 2 } | null) => void
  onCancel: (user: User | null) => void
  onKick: (user: User | null) => void
  onUnlock: (user: User) => void
  onWatermark: (user: User | null) => void
  onVip: (user: User | null) => void
  onDelete: (user: User | null) => void
  onPlatformAdmin: (user: User) => void
  onReload: () => void
}

function DetailRow({ label, children }: { label: string; children?: React.ReactNode }) {
  return (
    <div className="border-border/60 flex items-start gap-3 border-b px-2 py-2.5 last:border-b-0">
      <span className="text-muted-foreground w-20 shrink-0 text-sm">{label}</span>
      <span className="min-w-0 flex-1 text-sm break-all">{children || '-'}</span>
    </div>
  )
}

function formatDate(value?: string | null): string {
  if (!value) return '-'
  return String(value).replace('T', ' ').slice(0, 19)
}

/** 数据规则摘要：把规则条件拼成一句人话，便于在授权列表里看出「这条规则到底过滤什么」 */
const RESOURCE_LABELS: Record<string, string> = { customer: '客户', biz_order: '订单', supplier: '供应商' }
const ACTION_LABELS: Record<string, string> = { all: '读写', read: '查看', write: '编辑', delete: '删除' }
const OPERATOR_LABELS: Record<string, string> = {
  eq: '=', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤', in: '属于', not_in: '不属于', like: '包含', self: '= 当前用户', dept: '= 当前部门'
}
const FIELD_LABELS: Record<string, string> = { createBy: '创建人', createTime: '创建时间', updateBy: '更新人', updateTime: '更新时间', status: '状态', amount: '金额', name: '名称', phone: '电话', level: '等级', vip: 'VIP' }
function describeRule(rule?: DataRule | null): string {
  if (!rule) return '规则已失效或不存在'
  const resource = RESOURCE_LABELS[rule.resource] ?? rule.resource
  const action = ACTION_LABELS[rule.action] ?? rule.action
  const field = FIELD_LABELS[rule.ruleField] ?? rule.ruleField
  const operator = OPERATOR_LABELS[rule.ruleOperator] ?? rule.ruleOperator
  const raw = String(rule.ruleValue ?? '').trim().replace(/\$user\.deptIds/g, '当前部门').replace(/\$user\.id/g, '当前用户')
  let condition = `${field} ${operator}`
  if (raw && !['self', 'dept'].includes(rule.ruleOperator)) condition += ` ${raw}`
  const effectPrefix = rule.ruleEffect === 'deny' ? '排除' : '仅看'
  return `${resource} · ${action} · ${effectPrefix}（${condition}）`
}

/**
 * 用户详情（主从布局右栏）
 *
 * 两个 Tab：基本信息（含用户日志：登录 / 操作 / 密码修改）/ 权限配置（角色 + 个人例外授权）。
 * 权限口径：角色 = 系统分配的基础权限；个人授权 = 在角色之外额外追加的例外（并集、只增不减，不覆盖角色）。
 * 日志只随「基本信息」页展示，切到权限配置时不显示。
 * 档案 Tab 按需求砍掉，原基础字段并入「基本信息」。
 */
export function UserDetailPanel(props: UserDetailPanelProps) {
  const { user, refreshToken, superviseDeptEnabled, onEdit, onResetPassword, onStatus, onEmployment, onCancel, onKick, onUnlock, onWatermark, onVip, onDelete, onPlatformAdmin, onReload } = props
  const navigate = useNavigate()
  const [tab, setTab] = useState<'basic' | 'permission'>('basic')
  const [detail, setDetail] = useState<User | null>(null)
  const [loading, setLoading] = useState(false)
  const [grants, setGrants] = useState<Grant[] | null>(null)
  const [menus, setMenus] = useState<Menu[]>([])
  const [grantFormOpen, setGrantFormOpen] = useState(false)
  const [grantMode, setGrantMode] = useState<GrantFormMode>('menu')
  const [grantFormKey, setGrantFormKey] = useState(0)
  const [editingGrant, setEditingGrant] = useState<Grant | null>(null)
  const [onlineSession, setOnlineSession] = useState<OnlineUser | null>(null)
  /** 权限配置 Tab：角色列表、数据规则表（用于把 grant.ruleId 翻译成中文规则名） */
  const [roles, setRoles] = useState<Role[]>([])
  const [dataRules, setDataRules] = useState<DataRule[]>([])
  /** 角色已授予的菜单/按钮 id（用于菜单树标记"已由角色授予"，避免重复授权） */
  const [roleGrantedIds, setRoleGrantedIds] = useState<string[]>([])
  /** 部门树：全部部门选项（供管辖部门树用）+ 管辖部门勾选 */
  const [allDepts, setAllDepts] = useState<DeptOption[]>([])
  const [superviseDeptIds, setSuperviseDeptIds] = useState<string[]>([])
  const [savingSuperviseDepts, setSavingSuperviseDepts] = useState(false)
  const [savingMenuGrants, setSavingMenuGrants] = useState(false)
  /** 授权过期判断的基准时刻（挂载时固定，避免渲染期调用 Date.now 破坏纯度） */
  const [now] = useState(() => Date.now())
  /** 权限配置两栏的搜索关键字 */
  const [menuKeyword, setMenuKeyword] = useState('')
  const [dataKeyword, setDataKeyword] = useState('')
  /** 展开全部：控制是否显示每条授权的「到期 / 理由」明细 */
  const [expandGrants, setExpandGrants] = useState(false)
  const [expandDataGrants, setExpandDataGrants] = useState(false)
  /** 高级设置：数据规则属少数"收紧"场景，默认折叠，日常只展示三块配置 */
  const [showAdvanced, setShowAdvanced] = useState(false)
  /** 最终生效权限视图（角色 ∪ 个人授权，带来源），避免把例外表误认为全部权限 */
  const [effectivePerms, setEffectivePerms] = useState<EffectivePermission[] | null>(null)
  const [showEffective, setShowEffective] = useState(false)
  const [expiringGrants, setExpiringGrants] = useState<Grant[]>([])

  const userId = user?.id

  useEffect(() => {
    if (!userId) {
      setDetail(null)
      setGrants(null)
      setOnlineSession(null)
      return
    }
    let cancelled = false
    setLoading(true)
    fetchUserDetail(userId)
      .then(data => { if (!cancelled) setDetail(data) })
      .catch(e => toastError(e, '加载用户详情失败'))
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [userId, refreshToken])

  const loadGrants = useCallback(() => {
    if (!userId) return
    fetchGrants({ subjectType: 'user', subjectId: userId })
      .then(setGrants)
      .catch(() => setGrants([]))
  }, [userId])

  useEffect(() => { loadGrants() }, [loadGrants, refreshToken])

  // 最终权限视图 + 到期提醒：与授权列表一起刷新，口径由后端统一计算
  useEffect(() => {
    if (!userId) {
      setEffectivePerms(null)
      setExpiringGrants([])
      return
    }
    fetchEffectivePermissions(userId).then(setEffectivePerms).catch(() => setEffectivePerms([]))
    fetchExpiringGrants(7).then(setExpiringGrants).catch(() => setExpiringGrants([]))
  }, [userId, refreshToken])

  useEffect(() => {
    fetchMenus().then(setMenus).catch(() => setMenus([]))
  }, [])

  // 权限配置 Tab 依赖：角色列表（分配弹窗）+ 数据规则表（ruleId → 规则名）
  useEffect(() => {
    fetchRoleOptions().then(setRoles).catch(() => setRoles([]))
    fetchDataRules().then(setDataRules).catch(() => setDataRules([]))
  }, [])

  // 部门树选项：一次拉取（全租户部门）
  useEffect(() => {
    fetchBackendDepts().then(setAllDepts).catch(() => setAllDepts([]))
  }, [])

  // 用户切换 / 刷新：回显管辖部门（单独接口）
  useEffect(() => {
    if (!userId) { setSuperviseDeptIds([]); return }
    fetchUserSuperviseDepts(userId).then(setSuperviseDeptIds).catch(() => setSuperviseDeptIds([]))
  }, [userId, refreshToken])

  // 当前在线会话：只在 Redis 里，离线后查不到；在线时长取 lastActive - loginTime 的实时值
  useEffect(() => {
    if (!user?.username) { setOnlineSession(null); return }
    fetchOnlineUsers({ page: 1, pageSize: 100, keyword: user.username })
      .then(res => setOnlineSession(res.records.find(s => s.userId === user.id) ?? null))
      .catch(() => setOnlineSession(null))
  }, [user?.id, user?.username, refreshToken])

  const menuNameById = useMemo(() => new Map(menus.map(menu => [menu.id, menu.name])), [menus])
  const ruleNameById = useMemo(() => new Map(dataRules.map(rule => [rule.id, rule.name])), [dataRules])
  const ruleById = useMemo(() => new Map(dataRules.map(rule => [rule.id, rule])), [dataRules])
  /** 数据权限：带 ruleId 的个人授权（数据规则是全局的，主体绑定在 grant.ruleId 上） */
  const dataGrants = useMemo(() => (grants ?? []).filter(grant => !!grant.ruleId), [grants])
  /** 生效中的数据规则条数（status=1 且未过期）：命中即覆盖角色档位与管辖部门 */
  const activeDataRuleCount = useMemo(
    () => dataGrants.filter(grant => grant.status === 1 && !(grant.expireAt && new Date(grant.expireAt).getTime() < now)).length,
    [dataGrants, now]
  )
  /** 菜单权限：不带 ruleId 的个人授权 */
  const menuGrants = useMemo(() => (grants ?? []).filter(grant => !grant.ruleId), [grants])
  const filteredMenuGrants = useMemo(() => {
    const keyword = menuKeyword.trim().toLowerCase()
    if (!keyword) return menuGrants
    return menuGrants.filter(grant => (menuNameById.get(grant.permissionId) ?? grant.permissionId).toLowerCase().includes(keyword))
  }, [menuGrants, menuNameById, menuKeyword])
  const filteredDataGrants = useMemo(() => {
    const keyword = dataKeyword.trim().toLowerCase()
    if (!keyword) return dataGrants
    return dataGrants.filter(grant => (ruleNameById.get(grant.ruleId!) ?? grant.ruleId ?? '').toLowerCase().includes(keyword))
  }, [dataGrants, ruleNameById, dataKeyword])
  const onlineDuration = useMemo(() => {
    if (!onlineSession) return '-'
    const start = new Date(onlineSession.loginTime).getTime()
    const end = new Date(onlineSession.lastActive).getTime()
    const minutes = Math.max(0, Math.floor((end - start) / 60_000))
    if (minutes < 1) return '不足 1 分钟'
    if (minutes < 60) return `${minutes} 分钟`
    return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
  }, [onlineSession])

  const current = detail ?? user

  /** 角色数据范围档位：用户详情只带角色 id，需从全量角色表查 dataScope；多角色取最小（与后端 minScope 一致），无角色视为 1 全部 */
  const roleDataScope = useMemo(() => {
    const scopeById = new Map(roles.map(role => [role.id, role.dataScope ?? 1]))
    const scopes = (current?.roles ?? []).map(role => scopeById.get(role.id) ?? 1)
    return scopes.length ? Math.min(...scopes) : 1
  }, [current?.roles, roles])
  const DATA_SCOPE_LABELS: Record<number, string> = { 1: '全部数据', 2: '本部门及以下', 3: '本部门', 4: '仅本人' }
  /** 管辖部门只在角色 2/3 档生效；1 全量不过滤、4 仅本人，勾了也不起作用 */
  const superviseScopeActive = roleDataScope === 2 || roleDataScope === 3

  /** 角色已授予的菜单 id：并发拉取当前用户的每个角色，用于菜单树标记避免重复授权 */
  const userRoleIds = useMemo(() => (current?.roles ?? []).map(role => role.id), [current?.roles])
  const userRoleIdsKey = userRoleIds.join(',')
  useEffect(() => {
    const ids = userRoleIdsKey ? userRoleIdsKey.split(',') : []
    if (ids.length === 0) { setRoleGrantedIds([]); return }
    let cancelled = false
    Promise.all(ids.map(id => fetchRoleMenuIds(id).catch(() => [] as string[])))
      .then(groups => {
        if (cancelled) return
        setRoleGrantedIds(Array.from(new Set(groups.flat())))
      })
    return () => { cancelled = true }
  }, [userRoleIdsKey])

  const submitGrant = (values: GrantWritePayload, options?: { continueAfterSave?: boolean }) => {
    const editing = editingGrant
    const request = editing ? updateGrant(editing.id, values) : createGrant(values)
    request
      .then(() => {
        toast.success(editing ? '授权已更新' : '授权已新增')
        const keepOpen = !editing && options?.continueAfterSave
        setEditingGrant(null)
        loadGrants()
        onReload()
        if (keepOpen) {
          setGrantFormKey(key => key + 1)
        } else {
          setGrantFormOpen(false)
        }
      })
      .catch(e => toastError(e, '保存授权失败'))
  }

  const removeGrant = (grant: Grant) => {
    if (!window.confirm(`确认删除授权「${menuNameById.get(grant.permissionId) ?? grant.permissionId}」？`)) return
    deleteGrant(grant.id)
      .then(() => { toast.success('授权已删除'); loadGrants(); onReload() })
      .catch(e => toastError(e, '删除授权失败'))
  }

  /** 编辑数据规则：规则是全局的，改了会影响所有引用者，确认后跳转到数据规则页 */
  const editDataRule = (grant: Grant) => {
    const ruleName = ruleNameById.get(grant.ruleId!) ?? grant.ruleId ?? '该规则'
    if (!window.confirm(`数据规则「${ruleName}」是全局规则，修改会影响所有引用它的授权。确认前往数据规则页编辑？`)) return
    void navigate({ to: '/system/data-rule' })
  }

  /** 菜单树勾选即落库：新增/移除 sys_grant，理由使用快捷授权默认值，到期可在明细里再改 */
  const applyMenuGrantChange = (nextIds: string[], changes: MenuGrantChanges) => {
    void nextIds
    if (!userId || (!changes.added.length && !changes.removed.length)) return
    setSavingMenuGrants(true)
    const grantsByPermission = new Map(menuGrants.map(grant => [grant.permissionId, grant]))
    const tasks: Promise<unknown>[] = [
      ...changes.added.map(permissionId => createGrant({
        subjectType: 'user',
        subjectId: userId,
        permissionId,
        ruleId: null,
        reason: '个人菜单授权（快捷添加）'
      })),
      ...changes.removed.map(permissionId => {
        const grant = grantsByPermission.get(permissionId)
        return grant ? deleteGrant(grant.id) : Promise.resolve()
      })
    ]
    Promise.allSettled(tasks)
      .then(results => {
        const failed = results.filter(result => result.status === 'rejected').length
        if (failed > 0) {
          toast.error(`${failed} 项菜单授权操作失败，请检查后重试`)
        } else {
          toast.success(changes.added.length > 0 ? `已添加 ${changes.added.length} 项个人菜单授权` : '已移除个人菜单授权')
        }
        loadGrants()
        onReload()
      })
      .finally(() => setSavingMenuGrants(false))
  }

  /** 保存管辖部门：全量覆盖，后端自动展开子孙部门 */
  const saveSuperviseDepts = () => {
    if (!current) return
    setSavingSuperviseDepts(true)
    assignUserSuperviseDepts(current.id, superviseDeptIds)
      .then(() => { toast.success('管辖部门已更新，数据可见范围实时生效'); onReload() })
      .catch(e => toastError(e, '保存管辖部门失败'))
      .finally(() => setSavingSuperviseDepts(false))
  }

  if (!current) {
    return (
      <Card>
        <CardContent className="text-muted-foreground flex min-h-80 items-center justify-center text-sm">
          请从左侧列表点击账号，查看用户详情
        </CardContent>
      </Card>
    )
  }

  const cancelled = Number(current.cancelStatus) === 1
  const resigned = Number(current.employmentStatus) === 2
  const statusMap = cancelled ? cancelledBadge : userStatusMap[current.status] ?? userStatusMap[1]
  const employmentMeta = employmentStatusMap[current.employmentStatus ?? 1]

  return (
    <>
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 border-b pb-3">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar className="size-11 shrink-0">
            {current.avatar && <AvatarImage src={current.avatar} alt={current.realname || current.username} />}
            <AvatarFallback>{(current.realname || current.username).slice(0, 1).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate text-base font-semibold">{current.realname || current.username}</h3>
              {!cancelled && resigned && (
                <span className={`rounded-full px-2 py-0.5 text-xs ${employmentMeta.className}`}>离职</span>
              )}
              <span className={`rounded-full px-2 py-0.5 text-xs ${statusMap.className}`}>{statusMap.label}</span>
              {onlineSession && <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-600 dark:text-emerald-400">在线</span>}
            </div>
            <p className="text-muted-foreground mt-0.5 truncate font-mono text-xs">{current.username}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {hasPermission('system:user:update') && (
            <Button variant="outline" size="sm" onClick={() => onEdit(current)}><Pencil className="size-3.5" />编辑</Button>
          )}
          {hasPermission('system:user:reset-password') && (
            <Button variant="outline" size="sm" onClick={() => onResetPassword(current)}><KeyRound className="size-3.5" />重置密码</Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8"><MoreHorizontal className="size-4" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              {/* 账号状态 */}
              {hasPermission('system:user:update') && (
                <>
                  <DropdownMenuItem onClick={() => onStatus({ user: current, next: current.status === 1 ? 2 : 1 })}>
                    {current.status === 1 ? <ShieldBan className="size-4" /> : <ShieldCheck className="size-4" />}
                    {current.status === 1 ? '冻结账号' : '解冻账号'}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onUnlock(current)}><Unlock className="size-4" />解锁登录</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onKick(current)}><LogOut className="size-4" />强制下线</DropdownMenuItem>
                  {!cancelled && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => onEmployment({ user: current, next: resigned ? 1 : 2 })}>
                        {resigned ? <LogIn className="size-4" /> : <UserX className="size-4" />}
                        {resigned ? '办理复职' : '设为离职'}
                      </DropdownMenuItem>
                      <DropdownMenuItem className="text-destructive" onClick={() => onCancel(current)}><CircleX className="size-4" />注销账户</DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuSeparator />
                  {/* 配置与权限：管辖部门/个人菜单/登录日志已统一到下方 Tab，这里只留动作类操作 */}
                  <DropdownMenuItem onClick={() => onWatermark(current)}><Droplets className="size-4" />水印设置</DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      withOperationLog(`清除用户「${current.realname || current.username}」的权限缓存`, () => clearUserPermissionCache(current.id))
                        .then(result => toast.success(`已清除 ${result.cleared} 个角色的权限缓存，下次操作即生效`))
                        .catch(e => toastError(e, '清除失败'))
                    }
                  ><RefreshCcw className="size-4" />清除权限缓存</DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      withOperationLog(`重置用户「${current.realname || current.username}」的头像`, () => resetUserAvatar(current.id))
                        .then(() => toast.success('头像已重置为系统默认'))
                        .catch(e => toastError(e, '重置失败'))
                        .finally(onReload)
                    }
                  ><UserCog className="size-4" />重置头像</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {/* 身份设置 */}
                  <DropdownMenuItem onClick={() => onVip(current)}><BadgeCheck className="size-4" />VIP 设置</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onPlatformAdmin(current)}><ShieldCheck className="size-4" />平台管理员</DropdownMenuItem>
                </>
              )}
              {hasPermission('system:user:delete') && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-destructive" onClick={() => onDelete(current)}><Trash2 className="size-4" />删除用户</DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </CardHeader>

      <CardContent className="space-y-4 pt-4">
        <Segmented value={tab} onChange={value => setTab(value as 'basic' | 'permission')} options={TABS.map(t => ({ value: t.value, label: t.label }))} />

        {loading && !detail ? (
          <div className="space-y-2">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
        ) : tab === 'basic' ? (
          <div className="space-y-4">
          <div className="grid grid-cols-1 gap-x-6 lg:grid-cols-2">
            <dl>
              <DetailRow label="账号">{current.username}</DetailRow>
              <DetailRow label="姓名">{current.realname}</DetailRow>
              <DetailRow label="性别">{current.sex !== undefined ? SEX_LABELS[current.sex] ?? '-' : '-'}</DetailRow>
              <DetailRow label="手机号">{current.phone}</DetailRow>
              <DetailRow label="邮箱">{current.email}</DetailRow>
              <DetailRow label="座机">{current.telephone}</DetailRow>
              <DetailRow label="生日">{current.birthday?.slice(0, 10)}</DetailRow>
              <DetailRow label="职级">{current.level?.levelName}</DetailRow>
              <DetailRow label="水印">{current.watermarkEnabled ? '已开启' : '未开启'}</DetailRow>
            </dl>
            <dl>
              <DetailRow label="在职状态">
                <span className="inline-flex items-center gap-2">
                  {cancelled ? '已注销' : employmentMeta.label}
                  {!cancelled && resigned && current.resignedAt && <span className="text-muted-foreground text-xs">（{formatDate(current.resignedAt)} 起）</span>}
                  {!cancelled && hasPermission('system:user:update') && (
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto p-0 text-xs"
                      onClick={() => onEmployment({ user: current, next: resigned ? 1 : 2 })}
                    >
                      {resigned ? '办理复职' : '设为离职'}
                    </Button>
                  )}
                </span>
              </DetailRow>
              {cancelled && (
                <>
                  <DetailRow label="注销时间">{formatDate(current.cancelledAt)}</DetailRow>
                  <DetailRow label="注销原因">{current.cancelReason}</DetailRow>
                </>
              )}
              <DetailRow label="角色">{current.roles?.map(role => role.roleName).join('、')}</DetailRow>
              <DetailRow label="部门">{current.depts?.map(dept => dept.departName).join('、')}</DetailRow>
              <DetailRow label="岗位">{current.posts?.map(post => post.postName).join('、')}</DetailRow>
              <DetailRow label="创建时间">{formatDate(current.createTime)}</DetailRow>
              <DetailRow label="更新时间">{formatDate(current.updateTime)}</DetailRow>
              <DetailRow label="在线时长">{onlineDuration}{onlineSession && <span className="text-muted-foreground text-xs">（当前会话）</span>}</DetailRow>
              <DetailRow label="强制改密">{current.mustChangePassword === 1 ? '是' : '否'}</DetailRow>
              <DetailRow label="简介">{current.bio}</DetailRow>
            </dl>
          </div>

          <UserActivityLog user={current} refreshToken={refreshToken} />
          </div>
        ) : current.isPlatformAdmin === 1 ? (
          <div className="rounded-md border border-dashed px-4 py-10 text-center">
            <ShieldCheck className="text-muted-foreground mx-auto mb-3 size-8" />
            <p className="text-sm font-medium">平台管理员无需配置权限</p>
            <p className="text-muted-foreground mt-1 text-xs">
              该账号是平台管理员，默认拥有全部菜单与数据权限，个人授权不会生效。
            </p>
            <p className="text-muted-foreground mt-1 text-xs">
              若要限制其权限，请先通过「平台管理员」菜单取消该身份。
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {/* 汇总：先讲清权限来源，再展示数量，避免把系统角色权限误认为个人授权 */}
            <div className="bg-primary/5 rounded-md border p-3 text-xs">
              <p className="font-medium">最终权限 = 系统分配（角色）∪ 个人例外（菜单 + 数据范围）</p>
              <p className="text-muted-foreground mt-1 leading-relaxed">
                日常按下面三块配置即可，个人例外只做「放宽」、和角色合并，不覆盖角色：
              </p>
              <ul className="text-muted-foreground mt-1 space-y-0.5 leading-relaxed">
                <li>· <strong className="text-foreground font-medium">角色</strong>：系统分配的菜单与数据范围基线，绝大多数人只配这一项；</li>
                <li>· <strong className="text-foreground font-medium">个人菜单授权</strong>：在角色之外额外开放入口，点一下即加；</li>
                <li>· <strong className="text-foreground font-medium">管辖部门</strong>：在角色数据范围之外额外放宽到这些部门，点选即合并。</li>
              </ul>
              <p className="text-muted-foreground mt-2 leading-relaxed">
                少数场景需要「收紧」（如角色给了全部、这个人却只看本人）或按字段过滤时，才用下方的「高级设置 → 个人数据规则」，日常无需理会。
              </p>
            </div>
            {expiringGrants.some(grant => grant.subjectType === 'user' && grant.subjectId === userId) && (
              <div className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
                该用户有 {expiringGrants.filter(grant => grant.subjectType === 'user' && grant.subjectId === userId).length} 条授权将在 7 天内到期，请及时续期或解绑。
              </div>
            )}
            <div className="rounded-md border">
              <button
                type="button"
                className="flex w-full items-center justify-between px-3 py-2 text-left text-xs"
                onClick={() => setShowEffective(value => !value)}
              >
                <span className="font-medium">
                  最终生效功能权限
                  <span className="text-muted-foreground ml-2 font-normal">
                    {effectivePerms === null ? '加载中…' : `${effectivePerms.length} 项（角色 ∪ 个人授权）`}
                  </span>
                </span>
                <span className="text-muted-foreground">{showEffective ? '收起' : '展开'}</span>
              </button>
              {showEffective && (
                <div className="border-border/60 max-h-52 space-y-1 overflow-y-auto border-t px-3 py-2">
                  {effectivePerms?.length ? (
                    effectivePerms.map(item => (
                      <div key={item.code} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate">
                          {item.name} <span className="text-muted-foreground">({item.code})</span>
                        </span>
                        <span
                          className={
                            item.source === 'grant'
                              ? 'shrink-0 text-violet-600 dark:text-violet-400'
                              : item.source === 'both'
                                ? 'shrink-0 text-blue-600 dark:text-blue-400'
                                : 'text-muted-foreground shrink-0'
                          }
                        >
                          {item.source === 'grant' ? '个人授权' : item.source === 'both' ? '角色+个人' : '角色'}
                        </span>
                      </div>
                    ))
                  ) : (
                    <p className="text-muted-foreground py-2 text-center">暂无功能权限</p>
                  )}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b pb-3">
              <span className="text-muted-foreground text-xs">角色（系统分配）<strong className="text-foreground ml-1 text-sm tabular-nums">{current.roles?.length ?? 0}</strong></span>
              <span className="text-muted-foreground text-xs">个人菜单授权（放宽）<strong className="text-foreground ml-1 text-sm tabular-nums">{menuGrants.length}</strong></span>
              <span className="text-muted-foreground text-xs">管辖部门（放宽数据范围）<strong className="text-foreground ml-1 text-sm tabular-nums">{superviseDeptIds.length}</strong></span>
              <span className="text-muted-foreground ml-auto text-right text-[11px]">个人例外只做放宽，与角色合并</span>
            </div>

            {/* 角色配置：系统分配的基础权限，与个人例外授权明确区分 */}
            <section className="space-y-2">
              <div>
                <h4 className="flex items-center gap-2 text-sm font-medium">
                  角色权限（系统分配）
                  <span className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-normal text-blue-600 dark:text-blue-400">只读来源</span>
                </h4>
                <p className="text-muted-foreground mt-0.5 text-xs">角色决定基础菜单与数据范围，此处只读；如需调整请到「编辑用户」修改角色，或个人授权区追加例外</p>
              </div>
              {current.roles?.length ? (
                <div className="flex flex-wrap gap-1.5">
                  {current.roles.map(role => (
                    <span key={role.id} className="bg-secondary rounded-md border px-2 py-1 text-xs">
                      {role.roleName || role.roleCode}
                      {current.roleSources?.[role.id] === 'position' && (
                        <span className="text-muted-foreground ml-1">（岗位带入）</span>
                      )}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-muted-foreground text-xs">暂未分配角色</p>
              )}
            </section>

            {/* 数据范围：管辖部门（sys_user_supervise_dept），决定数据可见范围 */}
            <section className="bg-muted/20 rounded-md border">
              <div className="flex flex-wrap items-start justify-between gap-2 p-3 pb-2">
                <div>
                  <h4 className="flex items-center gap-2 text-sm font-medium">
                    角色数据范围补充（管辖部门）
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-normal ${superviseScopeActive ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' : 'bg-muted text-muted-foreground'}`}>
                      当前角色：{DATA_SCOPE_LABELS[roleDataScope]}
                    </span>
                  </h4>
                  <p className="text-muted-foreground mt-0.5 text-xs">勾选后可见这些部门成员创建的数据，用于补充角色的数据范围</p>
                </div>
                {hasPermission('system:user:update') && superviseDeptEnabled && (
                  <Button size="sm" variant="outline" disabled={savingSuperviseDepts} onClick={saveSuperviseDepts}>
                    {savingSuperviseDepts ? '保存中…' : '保存数据范围'}
                  </Button>
                )}
              </div>
              <div className="px-3 pb-3">
                {!superviseDeptEnabled ? (
                  <p className="text-muted-foreground rounded-md border border-dashed px-3 py-6 text-center text-xs">
                    当前租户未开通「监管部门数据权限」特性，此树不可用
                  </p>
                ) : (
                  <>
                    {activeDataRuleCount > 0 && (
                      <div className="mb-2 rounded-md border border-violet-500/40 bg-violet-500/5 px-3 py-2 text-xs">
                        <p className="text-violet-700 dark:text-violet-400 font-medium">
                          该用户已有 {activeDataRuleCount} 条生效中的数据规则，此树暂不生效
                        </p>
                        <p className="text-muted-foreground mt-1 text-[11px]">
                          个人数据规则命中后会完全覆盖角色数据范围与管辖部门；如需使用此树，请先移除下方的数据规则
                        </p>
                      </div>
                    )}
                    {!superviseScopeActive && (
                      <div className="mb-2 rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs">
                        <p className="text-amber-700 dark:text-amber-400 font-medium">
                          当前角色数据范围为「{DATA_SCOPE_LABELS[roleDataScope]}」，此处勾选暂不生效
                        </p>
                        <p className="text-muted-foreground mt-1 text-[11px]">
                          仅当角色数据范围为「本部门 / 本部门及以下」时才扩大可见范围；可先配置，待角色档位调整后自动生效
                        </p>
                      </div>
                    )}
                    {allDepts.length === 0 ? (
                      <p className="text-muted-foreground rounded-md border border-dashed px-3 py-6 text-center text-xs">
                        暂无部门数据，请先在「部门管理」中创建部门
                      </p>
                    ) : (
                      <DeptCheckTree depts={allDepts} checked={superviseDeptIds} onChange={setSuperviseDeptIds} readOnly={!hasPermission('system:user:update')} placeholder="搜索部门名称" />
                    )}
                  </>
                )}
              </div>
            </section>

            <div className="space-y-3">
              {/* 高级设置：个人数据规则 —— 少数"收紧/按字段过滤"场景才用，默认折叠 */}
              <section className="bg-muted/20 rounded-md border">
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-2 p-3 text-left"
                  onClick={() => setShowAdvanced(value => !value)}
                >
                  <span className="flex flex-col items-start gap-0.5">
                    <span className="flex items-center gap-2 text-sm font-medium">
                      高级设置：个人数据规则
                      <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-normal">少数场景</span>
                      {dataGrants.length > 0 && (
                        <span className="rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-normal text-violet-600 dark:text-violet-400">{dataGrants.length} 条</span>
                      )}
                    </span>
                    <span className="text-muted-foreground text-xs">仅当"放宽"不够用（要把某人范围收紧，或按字段过滤）时才配置，会覆盖角色范围</span>
                  </span>
                  <span className="text-muted-foreground shrink-0 text-xs">{showAdvanced ? '收起' : '展开'}</span>
                </button>
                {showAdvanced && (
                <div className="border-border/60 border-t pt-3">
                <div className="flex flex-wrap items-start justify-between gap-2 px-3 pb-2">
                  <div>
                    <p className="text-muted-foreground text-xs">命中后覆盖角色数据范围与管辖部门，须填写理由、可设到期；规则来自系统数据规则配置</p>
                  </div>
                  {hasPermission('system:grant:write') && (
                    <Button size="sm" variant="outline" onClick={() => { setEditingGrant(null); setGrantMode('data'); setGrantFormKey(key => key + 1); setGrantFormOpen(true) }}>新增数据授权</Button>
                  )}
                </div>
                <div className="flex items-center gap-2 px-3 pb-2">
                  <Input value={dataKeyword} onChange={e => setDataKeyword(e.target.value)} placeholder="搜索数据规则名称" className="h-8 flex-1 text-xs" />
                  <label className="text-muted-foreground flex shrink-0 cursor-pointer items-center gap-1 text-xs">
                    <input type="checkbox" className="accent-primary" checked={expandDataGrants} onChange={e => setExpandDataGrants(e.target.checked)} />展开全部
                  </label>
                </div>
                <div className="space-y-1.5 px-3 pb-3">
                  {grants === null ? (
                    <div className="space-y-2">{Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
                  ) : filteredDataGrants.length === 0 ? (
                    <div className="rounded-md border border-dashed py-8 text-center">
                      <p className="text-muted-foreground text-xs">暂无数据</p>
                      <p className="text-muted-foreground mt-1 text-[11px]">暂无可用数据权限</p>
                    </div>
                  ) : filteredDataGrants.map(grant => {
                    const expired = !!grant.expireAt && new Date(grant.expireAt).getTime() < now
                    const inactive = grant.status !== 1 || expired
                    return (
                      <div key={grant.id} className="hover:bg-accent/40 space-y-1 rounded-md border px-2.5 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
                            <span className="truncate">{ruleNameById.get(grant.ruleId!) ?? grant.ruleId}</span>
                            <span className={inactive ? 'bg-muted text-muted-foreground rounded px-1 py-0.5 text-[10px]' : 'rounded bg-emerald-500/15 px-1 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400'}>
                              {inactive ? '已失效' : '生效中'}
                            </span>
                          </span>
                          {hasPermission('system:grant:write') && (
                            <span className="flex gap-1">
                              <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => { setEditingGrant(grant); setGrantMode('data'); setGrantFormKey(key => key + 1); setGrantFormOpen(true) }}>编辑</Button>
                              <Button variant="ghost" size="sm" className="text-destructive h-6 px-1.5 text-xs" onClick={() => removeGrant(grant)}>解绑</Button>
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-muted-foreground pl-0.5 text-[11px]">{describeRule(ruleById.get(grant.ruleId!))}</p>
                          {hasPermission('system:rule:write') && (
                            <Button variant="link" size="sm" className="h-5 shrink-0 px-0.5 text-[11px]" onClick={() => editDataRule(grant)}>编辑规则</Button>
                          )}
                        </div>
                        <p className="text-muted-foreground pl-0.5 text-[11px]">权限点：{menuNameById.get(grant.permissionId) ?? grant.permissionId}</p>
                        {expandDataGrants && (
                          <p className="text-muted-foreground mt-1 pl-5 text-[11px]">
                            到期：{grant.expireAt ? formatDate(grant.expireAt) : '长期'} · 理由：{grant.reason || '-'}
                          </p>
                        )}
                      </div>
                    )
                  })}
                </div>
                </div>
                )}
              </section>

              {/* 个人菜单授权：用系统菜单树勾选，勾选即新增/取消即移除；下方保留明细用于维护理由/到期 */}
              <section className="bg-muted/20 rounded-md border">
                <div className="flex flex-wrap items-start justify-between gap-2 p-3 pb-2">
                  <div>
                    <h4 className="flex items-center gap-2 text-sm font-medium">
                      个人菜单授权
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-normal text-amber-600 dark:text-amber-400">例外</span>
                    </h4>
                    <p className="text-muted-foreground mt-0.5 text-xs">从系统菜单中勾选购选，勾选后立即生效；目录只用于分组，不单独授权</p>
                  </div>
                  {savingMenuGrants && <span className="text-muted-foreground text-xs">保存中…</span>}
                </div>
                <div className="px-3 pb-3">
                  <MenuGrantTree
                    menus={menus}
                    checkedIds={menuGrants.map(grant => grant.permissionId)}
                    roleGrantedIds={roleGrantedIds}
                    onChange={applyMenuGrantChange}
                    readOnly={!hasPermission('system:grant:write') || savingMenuGrants}
                  />
                </div>
                <div className="border-border/60 space-y-2 border-t px-3 pb-3 pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <h5 className="text-xs font-medium">已添加明细（{menuGrants.length}）</h5>
                    <span className="text-muted-foreground text-[11px]">可维护理由和到期时间</span>
                  </div>
                  {menuGrants.length > 0 && (
                    <div className="flex items-center gap-2">
                      <Input value={menuKeyword} onChange={e => setMenuKeyword(e.target.value)} placeholder="搜索权限点名称" className="h-8 flex-1 text-xs" />
                      <label className="text-muted-foreground flex shrink-0 cursor-pointer items-center gap-1 text-xs">
                        <input type="checkbox" className="accent-primary" checked={expandGrants} onChange={e => setExpandGrants(e.target.checked)} />展开全部
                      </label>
                    </div>
                  )}
                  <div className="space-y-1.5">
                    {grants === null ? (
                      <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
                    ) : filteredMenuGrants.length === 0 ? (
                      <p className="text-muted-foreground rounded-md border border-dashed py-6 text-center text-xs">暂无个人菜单授权，可在上方菜单树中勾选添加</p>
                    ) : filteredMenuGrants.map(grant => {
                      const expired = !!grant.expireAt && new Date(grant.expireAt).getTime() < now
                      const inactive = grant.status !== 1 || expired
                      return (
                        <div key={grant.id} className="hover:bg-accent/40 rounded-md border px-2.5 py-2">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
                              <span className="truncate">{menuNameById.get(grant.permissionId) ?? grant.permissionId}</span>
                              <span className={inactive ? 'bg-muted text-muted-foreground rounded px-1 py-0.5 text-[10px]' : 'rounded bg-emerald-500/15 px-1 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400'}>
                                {inactive ? '已失效' : '生效中'}
                              </span>
                            </span>
                            {hasPermission('system:grant:write') && (
                              <span className="flex gap-1">
                                <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => { setEditingGrant(grant); setGrantMode('menu'); setGrantFormKey(key => key + 1); setGrantFormOpen(true) }}>编辑</Button>
                                <Button variant="ghost" size="sm" className="text-destructive h-6 px-1.5 text-xs" onClick={() => removeGrant(grant)}>删除</Button>
                              </span>
                            )}
                          </div>
                          {expandGrants && (
                            <p className="text-muted-foreground mt-1 pl-5 text-[11px]">
                              到期：{grant.expireAt ? formatDate(grant.expireAt) : '长期'} · 理由：{grant.reason || '-'}
                            </p>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              </section>
            </div>

            {grantFormOpen && (
              <GrantFormDialog
                key={`${grantMode}-${editingGrant?.id ?? 'new'}-${grantFormKey}`}
                open={grantFormOpen}
                onOpenChange={setGrantFormOpen}
                grant={editingGrant}
                prefill={{ type: 'user', id: userId ?? '' }}
                mode={grantMode}
                showContinue={!editingGrant}
                onSubmit={submitGrant}
              />
            )}
          </div>
        )}
      </CardContent>
    </Card>
    </>
  )
}
