import type { Row, Table } from '@tanstack/react-table'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { StatusBadge } from '@/components/status-badge'
import { cn } from '@/lib/utils'
import { cancelledBadge, employmentStatusMap, userStatusMap, type User } from '../api'
import type { UserColumnsActions } from '../user-columns'

interface UserCardListProps {
  rows: Row<User>[]
  table: Table<User>
  actions: UserColumnsActions
  /** 当前在线用户 id 集合，用于绿点 */
  onlineIds: Set<string>
  loading: boolean
}

/**
 * 手机样式的用户卡片列表：勾选框 + 头像 + 姓名/账号/部门 + 状态 + 在线点。
 * 用户操作统一放到右侧详情面板的更多菜单里；点击卡片查看该用户详情。
 * 勾选与分页状态仍由外层 useServerTable 统一管理（与表格视图共用同一份 table 实例）。
 */
export function UserCardList({ rows, table, actions, onlineIds, loading }: UserCardListProps) {
  if (loading && rows.length === 0) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 rounded-lg border p-3">
            <div className="bg-muted h-4 w-4 shrink-0 animate-pulse rounded" />
            <div className="bg-muted size-10 shrink-0 animate-pulse rounded-full" />
            <div className="flex-1 space-y-2">
              <div className="bg-muted h-3.5 w-24 animate-pulse rounded" />
              <div className="bg-muted h-3 w-40 animate-pulse rounded" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (rows.length === 0) {
    return <p className="text-muted-foreground py-12 text-center text-sm">没有匹配的用户</p>
  }

  return (
    <div className="space-y-2">
      {/* 全选当前页 */}
      <label className="text-muted-foreground flex w-fit cursor-pointer items-center gap-2 px-1 text-xs">
        <input
          type="checkbox"
          className="accent-primary size-4"
          checked={table.getIsAllPageRowsSelected()}
          onChange={table.getToggleAllPageRowsSelectedHandler()}
        />
        全选本页
      </label>
      <div className="space-y-1.5">
        {rows.map(row => {
          const user = row.original
          const online = onlineIds.has(user.id)
          const active = user.id === actions.activeUserId
          const cancelled = Number(user.cancelStatus) === 1
          const resigned = Number(user.employmentStatus) === 2
          const meta = cancelled ? cancelledBadge : userStatusMap[user.status] ?? { label: String(user.status) }
          const employmentMeta = employmentStatusMap[user.employmentStatus ?? 1]
          const deptText = (user.depts ?? []).map(d => d.departName).join('、')
          return (
            <div
              key={row.id}
              className={cn(
                'hover:bg-accent/50 flex items-center gap-2.5 rounded-lg border p-2.5 transition-colors',
                row.getIsSelected() && 'bg-primary/5 border-primary/40',
                active && 'border-primary bg-primary/10'
              )}
            >
              <input
                type="checkbox"
                className="accent-primary size-4 shrink-0"
                checked={row.getIsSelected()}
                onChange={row.getToggleSelectedHandler()}
                aria-label={`选择 ${user.realname || user.username}`}
              />
              <button
                type="button"
                onClick={() => actions.onSelect(user)}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
                title="查看该用户详情"
              >
                <div className="relative shrink-0">
                  <Avatar className="size-10">
                    {user.avatar && <AvatarImage src={user.avatar} alt={user.realname || user.username} />}
                    <AvatarFallback>{(user.realname || user.username).slice(0, 1).toUpperCase()}</AvatarFallback>
                  </Avatar>
                  {online && <span className="border-background absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-emerald-500 bg-emerald-500" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="truncate text-sm font-medium">{user.realname || user.username}</span>
                    {Number(user.isPlatformAdmin) === 1 && (
                      <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] leading-none font-medium text-amber-700 dark:bg-amber-950 dark:text-amber-300">平台</span>
                    )}
                    {Number(user.vipLevel) === 1 && (
                      <span className="rounded-full bg-violet-100 px-1.5 py-0.5 text-[10px] leading-none font-medium text-violet-700 dark:bg-violet-950 dark:text-violet-300">VIP</span>
                    )}
                  </div>
                  <div className="text-muted-foreground mt-0.5 truncate text-xs">@{user.username}{deptText ? ` · ${deptText}` : ''}</div>
                </div>
              </button>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <div className="flex items-center gap-1">
                  {!cancelled && resigned && (
                    <span className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium ${employmentMeta.className}`}>离职</span>
                  )}
                  <StatusBadge ok={!cancelled && user.status === 1} label={meta.label} />
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
