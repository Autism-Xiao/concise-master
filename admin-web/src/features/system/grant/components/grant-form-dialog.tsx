import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AppFormDialog } from '@/components/app-form-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { fetchMenus, type Menu } from '@/features/system/menu/api'
import { fetchDataRules } from '@/features/system/data-rule/api'
import { FieldError, maxLength, requiredSelect, requiredWith, useFieldErrors } from '@/lib/form-validation'
import { SUBJECT_TYPE_LABELS, type Grant, type GrantSubjectType, type GrantWritePayload } from '../api'
import { SubjectPicker } from './subject-picker'

export type GrantFormMode = 'general' | 'menu' | 'data'

interface GrantFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** null 表示新增 */
  grant: Grant | null
  /** 新增时预填的主体（从用户管理等页面跳转过来） */
  prefill?: { type: GrantSubjectType; id: string }
  /** 从数据规则页「绑到角色」跳转过来时预选的规则 */
  prefillRuleId?: string
  /** 预选规则后锁定不可改（绑定场景规则由来源页决定） */
  lockRule?: boolean
  /** general=通用授权；menu=只选菜单/按钮；data=选资源权限点+数据规则 */
  mode?: GrantFormMode
  /** 新增时显示「保存后继续添加」 */
  showContinue?: boolean
  onSubmit: (values: GrantWritePayload, options?: { continueAfterSave?: boolean }) => void
}

interface PermissionTreeNode {
  menu: Menu
  children: PermissionTreeNode[]
}

interface FormState {
  subjectType: GrantSubjectType
  subjectId: string
  permissionId: string
  ruleId: string
  /** datetime-local 格式；空表示永久 */
  expireAt: string
  reason: string
}

const emptyForm: FormState = { subjectType: 'user', subjectId: '', permissionId: '', ruleId: '', expireAt: '', reason: '' }

/** ISO 字符串 ↔ datetime-local 输入值 */
function toLocalInput(iso?: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 16)
}

export function GrantFormDialog({ open, onOpenChange, grant, prefill, prefillRuleId, lockRule = false, mode = 'general', showContinue = false, onSubmit }: GrantFormDialogProps) {
  const [form, setForm] = useState<FormState>(() =>
    grant
      ? {
          subjectType: grant.subjectType,
          subjectId: grant.subjectId,
          permissionId: grant.permissionId,
          ruleId: grant.ruleId ?? '',
          expireAt: toLocalInput(grant.expireAt),
          reason: grant.reason ?? ''
        }
      : prefill
      ? { ...emptyForm, subjectType: prefill.type, subjectId: prefill.id, ruleId: prefillRuleId ?? '' }
      : { ...emptyForm, ruleId: prefillRuleId ?? '' }
  )
  const [menus, setMenus] = useState<Menu[]>([])
  const [rules, setRules] = useState<Array<{ id: string; name: string }>>([])
  const [continueAfterSave, setContinueAfterSave] = useState(false)
  const { errors, runValidation, clearError } = useFieldErrors()
  const isMenuMode = mode === 'menu'
  const isDataMode = mode === 'data'
  const isDedicatedMode = isMenuMode || isDataMode

  useEffect(() => {
    fetchMenus()
      .then(setMenus)
      .catch(() => setMenus([]))
    fetchDataRules()
      .then(list => setRules(list.filter(rule => rule.status === 1).map(rule => ({ id: rule.id, name: rule.name }))))
      .catch(() => setRules([]))
  }, [])

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm(prev => ({ ...prev, [key]: value }))
    clearError(key as string)
  }

  /** 可授权节点：菜单(1) + 按钮(2)，目录(0) 不参与授权 */
  const permissionItems = useMemo(
    () =>
      Object.fromEntries(
        menus
          .filter(menu => menu.menuType === 1 || menu.menuType === 2)
          .filter(menu => !!menu.perms || menu.menuType === 1)
          .map(menu => [menu.id, `${menu.name}${menu.perms ? ` · ${menu.perms}` : ''}${menu.menuType === 2 ? '（按钮）' : ''}`])
      ),
    [menus]
  )
  /** 数据授权的权限点改为层级选择：目录分组、菜单/按钮可选，操作与个人菜单树一致 */
  const [permKeyword, setPermKeyword] = useState('')
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set())
  const permissionTree = useMemo(() => {
    const nodes = new Map<string, PermissionTreeNode>()
    menus.forEach(menu => nodes.set(menu.id, { menu, children: [] }))
    const roots: PermissionTreeNode[] = []
    menus.forEach(menu => {
      const node = nodes.get(menu.id)!
      const parent = menu.parentId ? nodes.get(menu.parentId) : undefined
      if (parent) parent.children.push(node)
      else roots.push(node)
    })
    const sortTree = (list: PermissionTreeNode[]) => {
      list.sort((a, b) => (a.menu.sortNo ?? 0) - (b.menu.sortNo ?? 0))
      list.forEach(node => sortTree(node.children))
    }
    sortTree(roots)
    return roots
  }, [menus])

  const ruleItems = useMemo(() => {
    const items = Object.fromEntries(rules.map(rule => [rule.id, rule.name]))
    return isDataMode ? items : { none: '不绑定规则', ...items }
  }, [rules, isDataMode])

  const handleSubmit = () => {
    if (
      !runValidation(
        {
          ...(isDedicatedMode ? {} : { subjectId: [requiredSelect('主体')] }),
          permissionId: [requiredSelect('权限点')],
          ...(isDataMode ? { ruleId: [requiredSelect('数据规则')] } : {}),
          reason: [requiredWith('授权理由', maxLength(300, '授权理由'))]
        },
        form
      )
    )
      return
    onSubmit(
      {
        subjectType: form.subjectType,
        subjectId: form.subjectId.trim(),
        permissionId: form.permissionId,
        ruleId: form.ruleId || null,
        expireAt: form.expireAt ? new Date(form.expireAt).toISOString() : null,
        reason: form.reason.trim()
      },
      { continueAfterSave }
    )
  }

  const matchesKeyword = (node: PermissionTreeNode): boolean => {
    if (!permKeyword) return true
    const kw = permKeyword.trim().toLowerCase()
    if (!kw) return true
    return (
      node.menu.name.toLowerCase().includes(kw) ||
      (node.menu.perms ?? '').toLowerCase().includes(kw) ||
      node.children.some(matchesKeyword)
    )
  }

  const renderPermissionNode = (node: PermissionTreeNode, depth: number): ReactNode => {
    if (!matchesKeyword(node)) return null
    const menu = node.menu
    const isDir = menu.menuType === 0
    const selectable = !isDir && (!!menu.perms || menu.menuType === 1)
    const expanded = expandedDirs.has(menu.id) || !!permKeyword.trim()
    const selected = form.permissionId === menu.id
    return (
      <div key={menu.id}>
        <button
          type="button"
          disabled={!!grant || (!isDir && !selectable)}
          onClick={() => {
            if (isDir) {
              setExpandedDirs(prev => {
                const next = new Set(prev)
                if (next.has(menu.id)) next.delete(menu.id)
                else next.add(menu.id)
                return next
              })
              return
            }
            set('permissionId', menu.id)
          }}
          style={{ paddingLeft: 8 + depth * 14 }}
          className={`flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs ${
            selected ? 'bg-primary/15 text-primary font-medium' : 'hover:bg-accent/60'
          } ${isDir ? 'text-muted-foreground' : ''} disabled:cursor-not-allowed disabled:opacity-60`}
        >
          <span className="w-3 shrink-0">{isDir ? (expanded ? '▾' : '▸') : ''}</span>
          <span className="truncate">
            {menu.name}
            {menu.perms ? ` · ${menu.perms}` : ''}
            {menu.menuType === 2 ? '（按钮）' : ''}
          </span>
        </button>
        {isDir && expanded && node.children.map(child => renderPermissionNode(child, depth + 1))}
      </div>
    )
  }

  const title = grant
    ? isDataMode ? '编辑数据授权' : isMenuMode ? '编辑菜单授权' : '编辑授权'
    : isDataMode ? '新增数据授权' : isMenuMode ? '新增菜单授权' : '新增授权'
  const description = isMenuMode
    ? '仅从系统菜单/按钮中选择，授权只增不减；要收紧权限请调整角色。'
    : isDataMode
    ? '选择系统权限点并绑定数据规则，控制这个人能看到哪些行；授权只增不减。'
    : '并集模型：授权只会增加权限，不能回收角色已有的权限；要少给权限请调整角色。'

  return (
    <AppFormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      size="lg"
      formId="grant-form"
      onSubmit={handleSubmit}
    >
      {!isDedicatedMode && (
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>主体类型</Label>
            <Select
              value={form.subjectType}
              onValueChange={value => {
                set('subjectType', value as GrantSubjectType)
                set('subjectId', '')
              }}
              items={SUBJECT_TYPE_LABELS}
              disabled={!!grant}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(SUBJECT_TYPE_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-muted-foreground text-xs">新建时可选；编辑时主体不可改，请删除后重建。</p>
          </div>
          <div className="space-y-2">
            <Label>主体</Label>
            <SubjectPicker type={form.subjectType} value={form.subjectId} onChange={id => set('subjectId', id)} />
            <FieldError message={errors.subjectId} />
          </div>
        </div>
      )}

      <div className="space-y-2">
        <Label>{isDataMode ? '权限点（资源/菜单）' : isMenuMode ? '菜单/按钮权限点' : '权限点（菜单或按钮）'}</Label>
        <Input
          value={permKeyword}
          onChange={e => setPermKeyword(e.target.value)}
          placeholder="搜索菜单、按钮或权限码"
        />
        <div className="max-h-52 overflow-y-auto rounded-md border p-1">
          {permissionTree.length === 0 ? (
            <p className="text-muted-foreground px-2 py-6 text-center text-xs">暂无可用菜单/按钮</p>
          ) : (
            permissionTree.map(node => renderPermissionNode(node, 0))
          )}
        </div>
        <p className="text-muted-foreground text-xs">
          {form.permissionId
            ? `已选择：${permissionItems[form.permissionId] ?? form.permissionId}`
            : '目录仅用于分组，点击菜单或按钮即可选中'}
        </p>
        <FieldError message={errors.permissionId} />
      </div>

      <div className={isMenuMode ? '' : 'grid grid-cols-2 gap-4'}>
        {!isMenuMode && (
          <div className="space-y-2">
            <Label>{isDataMode ? '数据规则' : '数据规则（可选）'}</Label>
            <Select
              value={form.ruleId || (isDataMode ? undefined : 'none')}
              items={ruleItems}
              onValueChange={value => set('ruleId', value === 'none' ? '' : value)}
              disabled={lockRule}
            >
              <SelectTrigger>
                <SelectValue placeholder={isDataMode ? '选择一条系统数据规则' : undefined} />
              </SelectTrigger>
              <SelectContent>
                {!isDataMode && <SelectItem value="none">不绑定规则</SelectItem>}
                {rules.length === 0 ? (
                  <div className="text-muted-foreground px-2 py-3 text-center text-xs">
                    暂无可用的数据规则，请先到「用户管理 → 数据规则」创建
                  </div>
                ) : (
                  rules.map(rule => (
                    <SelectItem key={rule.id} value={rule.id}>
                      {rule.name}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
            <p className="text-muted-foreground text-xs">
              {lockRule
                ? '本规则已由来源页选定，绑定后该主体在此权限点看到的数据行按此规则过滤，命中即覆盖角色 data_scope。'
                : isDataMode
                ? '规则来自系统数据规则配置，决定这条授权能看到哪些行。'
                : '控制"能看到哪些行"；不绑则只给菜单/按钮，行范围回退角色 data_scope。'}
            </p>
            {isDataMode && <FieldError message={errors.ruleId} />}
          </div>
        )}
        <div className="space-y-2">
          <Label>过期时间（留空 = 长期）</Label>
          <Input type="datetime-local" value={form.expireAt} onChange={e => set('expireAt', e.target.value)} />
          <p className="text-muted-foreground text-xs">临时授权请务必填写，到期自动失效。</p>
        </div>
      </div>

      {showContinue && !grant && (
        <label className="text-muted-foreground flex cursor-pointer items-center gap-2 text-xs">
          <input type="checkbox" className="accent-primary" checked={continueAfterSave} onChange={e => setContinueAfterSave(e.target.checked)} />
          保存后继续添加
        </label>
      )}

      <div className="space-y-2">
        <Label htmlFor="grant-reason">授权理由</Label>
        <Input
          id="grant-reason"
          value={form.reason}
          onChange={e => set('reason', e.target.value)}
          placeholder="如：[跨部门协作] 小张查看订单，仅本周核对用"
          maxLength={300}
          aria-invalid={!!errors.reason}
        />
        <FieldError message={errors.reason} />
      </div>
    </AppFormDialog>
  )
}
