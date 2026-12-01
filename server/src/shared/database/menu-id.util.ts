import { createHash } from 'node:crypto'

/**
 * 历史菜单 id → 规范 32 位 hex 的确定性映射
 *
 * 与 1795170000000-NormalizeMenuIds 迁移使用同一算法：
 * "从零跑迁移" 与 "先跑旧迁移再统一" 必须得到同一批 id，否则授权引用会漂移。
 * md5 在这里只做标识映射，不用于任何密码/签名场景。
 */
export function stableMenuId(legacyId: string): string {
  return createHash('md5').update(`menu-id-v1:${legacyId}`).digest('hex')
}
