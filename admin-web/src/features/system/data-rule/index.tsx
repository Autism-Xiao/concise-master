import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link2, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { ColumnDef } from '@tanstack/react-table'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { RefreshButton } from '@/components/ui/refresh-button'
import { StatusBadge } from '@/components/status-badge'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { DataTable, DataTableColumnHeader, DataTablePagination, DataTableViewOptions, useDataTable } from '@/components/data-table'
import { hasPermission } from '@/lib/auth'
import { toastError } from '@/lib/toast-error'
import { withOperationLog } from '@/features/system/log/api'
import { createGrant, type GrantWritePayload } from '@/features/system/grant/api'
import { GrantFormDialog } from '@/features/system/grant/components/grant-form-dialog'
import {
  createDataRule,
  deleteDataRule,
  fetchDataRuleResources,
  fetchDataRules,
  updateDataRule,
  type DataRule,
  type DataRuleResource,
  type DataRuleWritePayload
} from './api'
import { DataRuleFormDialog } from './components/data-rule-form-dialog'

const columnLabels: Record<string, string> = {
  name: '规则名称',
  resource: '资源',
  action: '动作',
  ruleField: '过滤字段',
  ruleOperator: '运算符',
  ruleValue: '规则值',
  ruleEffect: '效果',
  priority: '优先级',
  status: '状态'
}

const ACTION_LABELS: Record<string, string> = { all: '读写通用', read: '仅查询', write: '仅新增/修改', delete: '仅删除' }
const OPERATOR_LABELS: Record<string, string> = {
  eq: '等于', ne: '不等于', gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于',
  in: '属于列表', not_in: '不属于列表', like: '包含', self: '是本人', dept: '属本人部门'
}

/** embedded=true 时由用户管理页内嵌，隐藏自己的页级标题，避免双层标题 */
export function DataRulePage({ embedded = false }: { embedded?: boolean } = {}) {
  const [list, setList] = useState<DataRule[] | null>(null)
  const [resources, setResources] = useState<DataRuleResource[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [booted, setBooted] = useState(false)
  const [resourceFilter, setResourceFilter] = useState('all')
  const [actionFilter, setActionFilter] = useState('all')
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<DataRule | null>(null)
  const [deleting, setDeleting] = useState<DataRule | null>(null)
  const [binding, setBinding] = useState<DataRule | null>(null)

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    fetchDataRules()
      .then(setList)
      .catch(e => setError(e instanceof Error ? e.message : '加载失败'))
      .finally(() => {
        setLoading(false)
        setBooted(true)
      })
  }, [])

  useEffect(load, [load])

  useEffect(() => {
    fetchDataRuleResources().then(setResources).catch(() => setResources([]))
  }, [])

  const rules = useMemo(() => list ?? [], [list])
  const resourceItems = useMemo(
    () => ({ all: '全部资源', ...Object.fromEntries(resources.map(item => [item.code, item.label])) }),
    [resources]
  )

  const openCreate = () => {
    setEditing(null)
    setFormOpen(true)
  }

  const openEdit = (rule: DataRule) => {
    setEditing(rule)
    setFormOpen(true)
  }

  const columns = useMemo<ColumnDef<DataRule>[]>(
    () => [
      {
        accessorKey: 'name',
        header: ({ column }) => <DataTableColumnHeader column={column} title="规则名称" />,
        cell: ({ row }) => <span className="font-medium">{row.getValue('name')}</span>
      },
      {
        accessorKey: 'resource',
        header: ({ column }) => <DataTableColumnHeader column={column} title="资源" />,
        cell: ({ row }) => <code className="bg-muted rounded px-1.5 py-0.5 text-xs">{row.getValue('resource')}</code>,
        filterFn: (row, id, value) => row.getValue(id) === value
      },
      {
        accessorKey: 'action',
        header: ({ column }) => <DataTableColumnHeader column={column} title="动作" />,
        cell: ({ row }) => ACTION_LABELS[row.getValue<string>('action')] ?? row.getValue('action'),
        filterFn: (row, id, value) => row.getValue(id) === value
      },
      {
        accessorKey: 'ruleField',
        header: ({ column }) => <DataTableColumnHeader column={column} title="过滤字段" />,
        cell: ({ row }) => <code className="text-xs">{row.getValue('ruleField')}</code>
      },
      {
        accessorKey: 'ruleOperator',
        header: ({ column }) => <DataTableColumnHeader column={column} title="运算符" />,
        cell: ({ row }) => OPERATOR_LABELS[row.getValue<string>('ruleOperator')] ?? row.getValue('ruleOperator')
      },
      {
        accessorKey: 'ruleValue',
        header: '规则值',
        enableSorting: false,
        cell: ({ row }) => <span className="text-muted-foreground">{row.getValue('ruleValue') || '-'}</span>
      },
      {
        accessorKey: 'ruleEffect',
        header: ({ column }) => <DataTableColumnHeader column={column} title="效果" />,
        cell: ({ row }) => {
          const effect = row.getValue<string>('ruleEffect')
          return <StatusBadge ok={effect === 'allow'} label={effect === 'allow' ? '允许' : '拒绝'} />
        }
      },
      {
        accessorKey: 'priority',
        header: ({ column }) => <DataTableColumnHeader column={column} title="优先级" />,
        cell: ({ row }) => <span className="tabular-nums">{row.getValue('priority')}</span>
      },
      {
        accessorKey: 'status',
        header: ({ column }) => <DataTableColumnHeader column={column} title="状态" />,
        cell: ({ row }) => {
          const status = row.getValue<number>('status')
          return <StatusBadge ok={status === 1} label={status === 1 ? '正常' : '停用'} />
        }
      },
      {
        id: 'actions',
        header: () => <div className="text-end">操作</div>,
        enableSorting: false,
        enableHiding: false,
        cell: ({ row }) => (
          <div className="text-end">
            {hasPermission('system:grant:write') && (
              <Button variant="ghost" size="icon" title="绑定到角色（批量复用）" onClick={() => setBinding(row.original)}>
                <Link2 className="size-4" />
                <span className="sr-only">绑定到角色</span>
              </Button>
            )}
            {hasPermission('system:rule:write') && (
              <Button variant="ghost" size="icon" onClick={() => openEdit(row.original)}>
                <Pencil className="size-4" />
                <span className="sr-only">编辑</span>
              </Button>
            )}
            {hasPermission('system:rule:write') && (
              <Button variant="ghost" size="icon" onClick={() => setDeleting(row.original)}>
                <Trash2 className="text-destructive size-4" />
                <span className="sr-only">删除</span>
              </Button>
            )}
          </div>
        )
      }
    ],
    []
  )

  const columnFilters = useMemo(() => {
    const filters: Array<{ id: string; value: string }> = []
    if (resourceFilter !== 'all') filters.push({ id: 'resource', value: resourceFilter })
    if (actionFilter !== 'all') filters.push({ id: 'action', value: actionFilter })
    return filters
  }, [resourceFilter, actionFilter])
  const { table, keyword, setKeyword } = useDataTable({ data: rules, columns, columnFilters, getRowId: rule => rule.id })

  const handleSubmit = (values: DataRuleWritePayload) => {
    const request = editing
      ? withOperationLog('更新数据权限', () => updateDataRule(editing.id, values))
      : withOperationLog('新增数据权限', () => createDataRule(values))
    request
      .then(() => {
        toast.success(editing ? '数据权限已更新' : '数据权限已创建')
        setFormOpen(false)
        load()
      })
      .catch(e => toastError(e, '保存失败'))
  }

  const handleDelete = () => {
    if (!deleting) return
    withOperationLog('删除数据权限', () => deleteDataRule(deleting.id))
      .then(() => {
        toast.success('数据权限已删除')
        load()
      })
      .catch(e => toastError(e, '删除失败'))
    setDeleting(null)
  }

  const handleBindSubmit = (values: GrantWritePayload) => {
    withOperationLog('数据权限绑定到角色', () => createGrant(values))
      .then(() => {
        toast.success('已绑定到角色，该主体在此权限点的数据范围将按此规则过滤')
        setBinding(null)
      })
      .catch(e => toastError(e, '绑定失败'))
  }

  return (
    <div className={embedded ? 'space-y-4' : 'space-y-6'}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          {!embedded && <h1 className="text-2xl font-bold">数据权限</h1>}
          <p className="text-muted-foreground text-sm">
            共 {rules.length} 条规则 · 规则只控制可见行；日常在「用户 → 权限配置」里给个人配范围即可，规则是少数「收紧 / 按字段过滤」场景才用的高级能力
          </p>
          <p className="text-muted-foreground mt-1 text-xs">
            想批量复用：点规则行末的「绑定到角色」图标，把规则挂到角色/部门/岗位的主体 + 权限点上，该主体下所有人自动继承（个人例外可覆盖）。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {hasPermission('system:rule:write') && (
            <Button onClick={openCreate}>
              <Plus />
              新增规则
            </Button>
          )}
        </div>
      </div>

      {!booted ? (
        <Card>
          <CardContent className="space-y-3 py-6">
            <Skeleton className="h-9 w-full max-w-md" />
            <Skeleton className="h-64 w-full" />
          </CardContent>
        </Card>
      ) : error ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12">
            <p className="text-muted-foreground text-sm">{error}</p>
            <Button variant="outline" onClick={load}>
              重试
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full max-w-xs">
                <Input placeholder="搜索规则名称 / 字段" value={keyword} onChange={e => setKeyword(e.target.value)} />
              </div>
              <Select value={resourceFilter} onValueChange={setResourceFilter} items={resourceItems}>
                <SelectTrigger className="h-9 w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(resourceItems).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={actionFilter} onValueChange={setActionFilter} items={{ all: '全部动作', ...ACTION_LABELS }}>
                <SelectTrigger className="h-9 w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部动作</SelectItem>
                  {Object.entries(ACTION_LABELS).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <RefreshButton onClick={() => void load()} disabled={loading} spinning={loading} className="ms-auto" />
              <DataTableViewOptions table={table} columnLabels={columnLabels} />
            </div>

            <DataTable table={table} loading={loading} emptyText="没有匹配的规则" />
            <DataTablePagination table={table} />
          </CardContent>
        </Card>
      )}

      {formOpen && (
        <DataRuleFormDialog key={editing?.id ?? 'new'} open={formOpen} onOpenChange={setFormOpen} rule={editing} onSubmit={handleSubmit} />
      )}

      {binding && (
        <GrantFormDialog
          key={`bind-${binding.id}`}
          open
          onOpenChange={open => !open && setBinding(null)}
          grant={null}
          prefill={{ type: 'role', id: '' }}
          prefillRuleId={binding.id}
          lockRule
          onSubmit={handleBindSubmit}
        />
      )}

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={value => !value && setDeleting(null)}
        description={<>即将删除数据权限「{deleting?.name}」。若仍被授权引用，后端会拒绝删除。</>}
        onConfirm={handleDelete}
      />
    </div>
  )
}
