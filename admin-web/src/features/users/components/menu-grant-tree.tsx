import { useMemo, useState } from 'react'
import { ChevronRight, Settings2 } from 'lucide-react'
import type { Menu } from '@/features/system/menu/api'
import { cn } from '@/lib/utils'

type MenuNode = Menu & { children: MenuNode[] }
type CheckState = 'checked' | 'indeterminate' | 'unchecked' | 'none'

export interface MenuGrantChanges {
  added: string[]
  removed: string[]
}

interface MenuGrantTreeProps {
  /** 系统菜单扁平列表（含按钮） */
  menus: Menu[]
  /** 当前用户的个人菜单授权 permissionId 列表 */
  checkedIds: string[]
  /** 角色已授予的菜单/按钮 id（只做标记，不参与勾选；提示"已由角色授予"避免重复授权） */
  roleGrantedIds?: string[]
  /** 勾选变化：返回新的个人授权 id 列表，以及本次新增/移除的差量 */
  onChange: (nextIds: string[], changes: MenuGrantChanges) => void
  /** 已勾选节点的「维护理由/到期」入口；传入后在每个已勾选的菜单/按钮后显示设置图标 */
  onEditGrant?: (permissionId: string) => void
  /** 只读时隐藏设置图标 */
  readOnly?: boolean
  placeholder?: string
  className?: string
}

function buildTree(menus: Menu[]): MenuNode[] {
  const nodes = menus
    .filter(menu => menu.status !== '0')
    .map(menu => ({ ...menu, children: [] as MenuNode[] }))
  const byId = new Map(nodes.map(node => [node.id, node]))
  const roots: MenuNode[] = []

  nodes.forEach(node => {
    const parent = node.parentId ? byId.get(node.parentId) : undefined
    if (parent) parent.children.push(node)
    else roots.push(node)
  })

  const sort = (list: MenuNode[]) => {
    list.sort((a, b) => Number(a.sortNo ?? 0) - Number(b.sortNo ?? 0) || a.name.localeCompare(b.name))
    list.forEach(node => sort(node.children))
  }
  sort(roots)
  return roots
}

/** 目录本身不写入 sys_grant，只负责组织层级；菜单和按钮才参与个人授权 */
function collectSelectableIds(node: MenuNode): string[] {
  if (node.menuType === 0) return node.children.flatMap(collectSelectableIds)
  return [node.id, ...node.children.flatMap(collectSelectableIds)]
}

/**
 * 个人菜单授权树：从系统菜单中勾选，勾选变化由父组件直接落库。
 * 与部门树的区别：目录不可单独授权，勾选目录=勾选其下全部菜单/按钮。
 */
export function MenuGrantTree({ menus, checkedIds, roleGrantedIds = [], onChange, onEditGrant, readOnly, placeholder = '搜索菜单或权限点', className }: MenuGrantTreeProps) {
  const [keyword, setKeyword] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const tree = useMemo(() => buildTree(menus), [menus])
  const checkedSet = useMemo(() => new Set(checkedIds), [checkedIds])
  const roleGrantedSet = useMemo(() => new Set(roleGrantedIds), [roleGrantedIds])

  const matchesKeyword = (node: MenuNode): boolean => {
    const kw = keyword.trim().toLowerCase()
    if (!kw) return true
    if (node.name.toLowerCase().includes(kw)) return true
    if ((node.perms ?? '').toLowerCase().includes(kw)) return true
    return node.children.some(matchesKeyword)
  }

  const stateOf = (node: MenuNode): CheckState => {
    const ids = collectSelectableIds(node)
    if (ids.length === 0) return 'none'
    const checkedCount = ids.filter(id => checkedSet.has(id)).length
    if (checkedCount === 0) return 'unchecked'
    return checkedCount === ids.length ? 'checked' : 'indeterminate'
  }

  const toggleNode = (node: MenuNode, state: CheckState) => {
    if (readOnly || state === 'none') return
    const ids = collectSelectableIds(node)
    const shouldRemove = state === 'checked'
    const removed = shouldRemove ? ids.filter(id => checkedSet.has(id)) : []
    const added = shouldRemove ? [] : ids.filter(id => !checkedSet.has(id))
    const next = shouldRemove ? checkedIds.filter(id => !removed.includes(id)) : [...checkedIds, ...added]
    onChange(next, { added, removed })
  }

  const toggleCollapsed = (id: string) => setCollapsed(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const renderNode = (node: MenuNode, depth: number): React.ReactNode => {
    if (!matchesKeyword(node)) return null
    const state = stateOf(node)
    const hasChildren = node.children.length > 0
    const isCollapsed = collapsed.has(node.id) && !keyword.trim()
    const canToggle = state !== 'none' && !readOnly
    const isButton = node.menuType === 2
    const isDirectory = node.menuType === 0

    return (
      <div key={node.id}>
        <div className={cn('hover:bg-accent/50 flex items-center gap-1 rounded px-1 py-1 text-sm', !canToggle && 'text-muted-foreground')} style={{ paddingLeft: depth * 16 + 2 }}>
          {hasChildren ? (
            <button type="button" className="text-muted-foreground size-4 shrink-0" onClick={() => toggleCollapsed(node.id)} aria-label={isCollapsed ? '展开' : '折叠'}>
              <ChevronRight className={cn('size-3.5 transition-transform', !isCollapsed && 'rotate-90')} />
            </button>
          ) : (
            <span className="size-4 shrink-0" />
          )}
          <label className={cn('flex min-w-0 flex-1 items-center gap-2', canToggle ? 'cursor-pointer' : 'cursor-default')}>
            <input
              type="checkbox"
              className="accent-primary size-3.5 shrink-0"
              checked={state === 'checked'}
              ref={el => { if (el) el.indeterminate = state === 'indeterminate' }}
              disabled={!canToggle}
              onChange={() => toggleNode(node, state)}
              aria-label={node.name}
            />
            <span className={cn('truncate', isDirectory && 'font-medium')}>{node.name}</span>
            {!isDirectory && roleGrantedSet.has(node.id) && (
              <span className="shrink-0 rounded bg-blue-500/15 px-1 py-0.5 text-[10px] text-blue-600 dark:text-blue-400" title="该权限已由角色授予，个人授权无需重复勾选">已由角色授予</span>
            )}
            {isButton && <span className="bg-muted shrink-0 rounded px-1 py-0.5 font-mono text-[10px]">{node.perms || '按钮'}</span>}
            {!isButton && !isDirectory && node.url && <span className="text-muted-foreground shrink-0 font-mono text-[10px]">{node.url}</span>}
            {state === 'indeterminate' && <span className="text-muted-foreground text-[10px]">部分已选</span>}
            {onEditGrant && !readOnly && !isDirectory && checkedSet.has(node.id) && (
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground shrink-0 rounded p-0.5"
                title="维护该授权的理由与到期时间"
                onClick={event => { event.preventDefault(); event.stopPropagation(); onEditGrant(node.id) }}
              >
                <Settings2 className="size-3" />
              </button>
            )}
          </label>
        </div>
        {hasChildren && !isCollapsed && node.children.map(child => renderNode(child, depth + 1))}
      </div>
    )
  }

  return (
    <div className={cn('space-y-2', className)}>
      {!readOnly && (
        <input
          value={keyword}
          onChange={e => setKeyword(e.target.value)}
          placeholder={placeholder}
          className="border-input placeholder:text-muted-foreground h-8 w-full rounded-md border bg-transparent px-2.5 text-xs outline-none focus:ring-1 focus:ring-ring"
        />
      )}
      <div className="h-60 overflow-y-auto rounded-md border p-1.5">
        {tree.length === 0 ? (
          <p className="text-muted-foreground py-8 text-center text-xs">暂无系统菜单</p>
        ) : (
          tree.map(node => renderNode(node, 0))
        )}
      </div>
      <div className="text-muted-foreground text-[11px]">
        已选 {checkedIds.length} 项个人菜单权限 · 勾选后立即添加，取消勾选立即移除；父级会连同子级一起处理
      </div>
    </div>
  )
}
