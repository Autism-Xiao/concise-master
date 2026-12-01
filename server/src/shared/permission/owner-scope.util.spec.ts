import type { SelectQueryBuilder } from 'typeorm'

import { applyOwnerScope, needsOwnerScope, type OwnerScopeActor } from './owner-scope.util'

/**
 * owner 级行权限档位测试
 *
 * 锁住「角色定基线、个人管辖部门做放宽」的核心语义：
 * - 全部(1)：完全不过滤；
 * - 收窄档(2/3/4) + 有监管部门：自己创建 ∪ 监管部门成员创建；
 * - 收窄档无监管部门：只看自己（宁可少看，不可越权）。
 */

interface Captured {
  where: Array<{ sql: string; params?: Record<string, unknown> }>
}

function createQb(): { qb: SelectQueryBuilder<Record<string, unknown>>; captured: Captured } {
  const captured: Captured = { where: [] }
  const qb = {
    andWhere(sql: string, params?: Record<string, unknown>) {
      captured.where.push({ sql, params })
      return qb
    }
  }
  return { qb: qb as unknown as SelectQueryBuilder<Record<string, unknown>>, captured }
}

function actor(scope: number, superviseDeptIds: string[] = []): OwnerScopeActor {
  return { id: 'user-1', roles: [{ id: 'role-1', dataScope: scope }], superviseDeptIds }
}

describe('owner 级数据范围', () => {
  it('全部数据(1)：不过滤、不需要 owner scope', () => {
    expect(needsOwnerScope(actor(1))).toBe(false)
    const { qb, captured } = createQb()
    applyOwnerScope(qb, 'customer', actor(1, ['dept-9']))
    expect(captured.where).toHaveLength(0)
  })

  it('平台管理员：不过滤', () => {
    const admin = { ...actor(4, ['dept-9']), isPlatformAdmin: 1 }
    expect(needsOwnerScope(admin)).toBe(false)
    const { qb, captured } = createQb()
    applyOwnerScope(qb, 'customer', admin)
    expect(captured.where).toHaveLength(0)
  })

  it('收窄档无监管部门：只看自己创建', () => {
    for (const scope of [2, 3, 4]) {
      const { qb, captured } = createQb()
      applyOwnerScope(qb, 'customer', actor(scope))
      expect(captured.where).toHaveLength(1)
      expect(captured.where[0].sql).toContain('createBy = :__ownerScopeId')
    }
  })

  it('仅本人(4) + 管辖部门：放宽为自己 ∪ 监管部门成员（放宽模型核心语义）', () => {
    const { qb, captured } = createQb()
    applyOwnerScope(qb, 'customer', actor(4, ['dept-1', 'dept-2']))
    expect(captured.where).toHaveLength(1)
    const sql = captured.where[0].sql
    expect(sql).toContain('EXISTS')
    expect(sql).toContain('sys_user_depart')
    expect(sql).toContain('IN (:...__ownerScopeDeptIds)')
    expect(captured.where[0].params).toMatchObject({
      __ownerScopeId: 'user-1',
      __ownerScopeDeptIds: ['dept-1', 'dept-2']
    })
  })

  it('部门档(2/3) + 管辖部门：放宽为自己 ∪ 监管部门成员', () => {
    for (const scope of [2, 3]) {
      const { qb, captured } = createQb()
      applyOwnerScope(qb, 'bizOrder', actor(scope, ['dept-7']))
      expect(captured.where[0].sql).toContain('EXISTS')
      expect(captured.where[0].params).toMatchObject({ __ownerScopeDeptIds: ['dept-7'] })
    }
  })

  it('多角色取最小档：含全部(1)时不过滤', () => {
    const multi: OwnerScopeActor = { id: 'user-1', roles: [{ dataScope: 4 }, { dataScope: 1 }] }
    expect(needsOwnerScope(multi)).toBe(false)
  })
})
