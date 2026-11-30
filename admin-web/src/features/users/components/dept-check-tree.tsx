import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { buildTree, collectSubtreeIds, type TreeNode } from '@/lib/dept-tree.util'

export interface DeptOption {
  id: string
  departName: string
  parentId?: string | null
  departOrder?: number | string | null
  status?: string
}

interface DeptCheckTreeProps {
  depts: DeptOption[]
  /** 已勾选的部门 id */
  checked: string[]
  /** 勾选变化回调：传新的 id 数组（顺序保留，供主部门使用） */
  onChange: (ids: string[]) => void
  /** 是否显示"设为主部门"操作（第一个 id 即主部门）；所属部门树传 true，管辖部门树传 false */
  showPrimary?: boolean
  /** 只读（无勾选交互），仅展示 */
  readOnly?: boolean
  placeholder?: string
  className?: string
}

type CheckState = 'checked' | 'indeterminate' | 'unchecked'

/**
 * 三态部门勾选树：父子联动（勾父=勾整棵子树；父状态由子节点推导，半选=indeterminate）。
 * 基于 lib/dept-tree.util 的 buildTree + collectSubtreeIds，无外部依赖。
 * 勾选顺序保留：新勾的追加到末尾，取消则移除——供"第一个为主部门"的语义使用。
 */
export function DeptCheckTree({ depts, checked, onChange, showPrimary, readOnly, placeholder = '搜索部门名称', className }: DeptCheckTreeProps) {
  const [keyword, setKeyword] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const tree = useMemo(
    () => buildTree(depts, (a, b) => Number(a.departOrder ?? 0) - Number(b.departOrder ?? 0) || a.departName.localeCompare(b.departName)),
    [depts]
  )
  const byId = useMemo(() => new Map(depts.map(d => [d.id, d])), [depts])
  const checkedSet = useMemo(() => new Set(checked), [checked])

  /** 计算节点状态：自身选中 → checked；否则看后代是否有选中 → indeterminate；否则 unchecked */
  const stateOf = (node: TreeNode<DeptOption>): CheckState => {
    if (checkedSet.has(node.id)) return 'checked'
    const hasSelectedDesc = collectSubtreeIds(node.id, depts).size > 1 && [...checkedSet].some(id => id !== node.id && collectSubtreeIds(node.id, depts).has(id))
    return hasSelectedDesc ? 'indeterminate' : 'unchecked'
  }

  const toggleNode = (node: TreeNode<DeptOption>, state: CheckState) => {
    if (readOnly) return
    const subtreeIds = collectSubtreeIds(node.id, depts)
    let next: string[]
    if (state === 'checked') {
      // 取消：连同整棵子树从已选里去掉
      next = checked.filter(id => !subtreeIds.has(id))
    } else {
      // 勾选/半选补齐：把整棵子树里尚未选中的追加到末尾（保持顺序）
      const additions = [...subtreeIds].filter(id => !checkedSet.has(id))
      next = [...checked, ...additions]
    }
    onChange(next)
  }

  const toggleCollapsed = (id: string) => setCollapsed(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const matchesKeyword = (node: TreeNode<DeptOption>): boolean => {
    if (!keyword.trim()) return true
    if (node.departName.toLowerCase().includes(keyword.trim().toLowerCase())) return true
    return node.children.some(matchesKeyword)
  }

  const renderNode = (node: TreeNode<DeptOption>, depth: number) => {
    if (!matchesKeyword(node)) return null
    const state = stateOf(node)
    const isCollapsed = collapsed.has(node.id) && !keyword.trim()
    const hasChildren = node.children.length > 0
    return (
      <div key={node.id}>
        <div
          className={cn('hover:bg-accent/50 flex items-center gap-1 rounded px-1 py-1 text-sm', readOnly && 'cursor-default')}
          style={{ paddingLeft: depth * 16 + 2 }}
        >
          {hasChildren ? (
            <button type="button" className="text-muted-foreground size-4 shrink-0" onClick={() => toggleCollapsed(node.id)} aria-label={isCollapsed ? '展开' : '折叠'}>
              <ChevronRight className={cn('size-3.5 transition-transform', !isCollapsed && 'rotate-90')} />
            </button>
          ) : (
            <span className="size-4 shrink-0" />
          )}
          <label className={cn('flex min-w-0 flex-1 items-center gap-2', readOnly ? '' : 'cursor-pointer')}>
            <input
              type="checkbox"
              className="accent-primary size-3.5 shrink-0"
              checked={state === 'checked'}
              ref={el => { if (el) el.indeterminate = state === 'indeterminate' }}
              onChange={() => toggleNode(node, state)}
              disabled={readOnly}
              aria-label={node.departName}
            />
            <span className="truncate">{node.departName}</span>
            {showPrimary && checkedSet.has(node.id) && checked[0] === node.id && (
              <span className="shrink-0 rounded bg-primary/15 px-1 py-0.5 text-[10px] text-primary">主部门</span>
            )}
            {byId.get(node.id)?.status === '0' && <span className="text-muted-foreground text-[10px]">停用</span>}
          </label>
          {showPrimary && !readOnly && checkedSet.has(node.id) && checked[0] !== node.id && (
            <button
              type="button"
              className="text-primary shrink-0 text-[10px] hover:underline"
              title="设为主部门"
              onClick={() => onChange([node.id, ...checked.filter(id => id !== node.id)])}
            >
              设为主
            </button>
          )}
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
      <div className="max-h-56 overflow-y-auto rounded-md border p-1.5">
        {tree.length === 0 ? (
          <p className="text-muted-foreground py-6 text-center text-xs">暂无部门数据</p>
        ) : (
          tree.map(node => renderNode(node, 0))
        )}
      </div>
      <div className="text-muted-foreground text-[11px]">
        已选 {checked.length} 个部门{showPrimary && checked.length > 0 ? ` · 第一个为主部门${byId.get(checked[0]) ? `（${byId.get(checked[0])!.departName}）` : ''}` : ''}
      </div>
    </div>
  )
}
