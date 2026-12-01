import type { MigrationInterface, QueryRunner } from 'typeorm'

import { stableMenuId } from '../../shared/database/menu-id.util'

/**
 * 统一 sys_permission.id 为真正的 32 位十六进制字符串（MySQL 侧，逻辑与 PG 版一致）
 *
 * 用确定性 md5('menu-id-v1:' + 旧 id) 做映射：
 * - 确定性保证「从零跑迁移」与「先跑旧迁移再统一」得到同一批 id；
 * - md5 只作为 id，不用于密码/签名。
 *
 * 引用面：parent_id、sys_grant、sys_tenant_menu 无 FK 必须显式改；
 * sys_role_permission 若有 ON UPDATE CASCADE 会自动跟随，末尾再兜底 UPDATE 一遍。
 * 映射表 sys_menu_id_normalize_map 保留作审计/回滚凭据。
 */
const MAP_TABLE = 'sys_menu_id_normalize_map'

export class NormalizeMenuIds1795170000000 implements MigrationInterface {
  name = 'NormalizeMenuIds1795170000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS \`${MAP_TABLE}\` (
        \`old_id\` varchar(32) NOT NULL PRIMARY KEY,
        \`new_id\` varchar(32) NOT NULL UNIQUE,
        \`created_at\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`
    )

    const legacy = (await queryRunner.query(
      'SELECT `id` FROM `sys_permission` WHERE `id` NOT REGEXP \'^[0-9a-f]{32}$\''
    )) as Array<{ id: string }>
    if (legacy.length === 0) return

    const pairs = legacy.map(row => ({ oldId: row.id, newId: stableMenuId(row.id) }))

    for (const { newId } of pairs) {
      const hit = await queryRunner.query('SELECT 1 FROM `sys_permission` WHERE `id` = ? LIMIT 1', [newId])
      if (hit.length > 0) {
        throw new Error(`菜单 id 规范化中止：目标 id 已存在 ${newId}`)
      }
    }

    for (const { oldId, newId } of pairs) {
      await queryRunner.query(
        `INSERT IGNORE INTO \`${MAP_TABLE}\` (\`old_id\`, \`new_id\`) VALUES (?, ?)`,
        [oldId, newId]
      )
    }

    // 先主键（FK CASCADE 跟随），再修无 FK 引用，最后兜底角色授权
    for (const { oldId, newId } of pairs) {
      await queryRunner.query('UPDATE `sys_permission` SET `id` = ?, `update_time` = NOW() WHERE `id` = ?', [newId, oldId])
    }
    for (const { oldId, newId } of pairs) {
      await queryRunner.query('UPDATE `sys_permission` SET `parent_id` = ? WHERE `parent_id` = ?', [newId, oldId])
      await queryRunner.query('UPDATE `sys_grant` SET `permission_id` = ? WHERE `permission_id` = ?', [newId, oldId])
      await queryRunner.query('UPDATE `sys_tenant_menu` SET `permission_id` = ? WHERE `permission_id` = ?', [newId, oldId])
      await queryRunner.query('UPDATE `sys_role_permission` SET `permission_id` = ? WHERE `permission_id` = ?', [newId, oldId])
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const exists = await queryRunner.query(
      'SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?',
      [MAP_TABLE]
    )
    if (exists.length === 0) return

    const pairs = (await queryRunner.query(
      `SELECT \`old_id\`, \`new_id\` FROM \`${MAP_TABLE}\``
    )) as Array<{ old_id: string; new_id: string }>
    for (const { old_id, new_id } of pairs) {
      await queryRunner.query('UPDATE `sys_permission` SET `id` = ? WHERE `id` = ?', [old_id, new_id])
    }
    for (const { old_id, new_id } of pairs) {
      await queryRunner.query('UPDATE `sys_permission` SET `parent_id` = ? WHERE `parent_id` = ?', [old_id, new_id])
      await queryRunner.query('UPDATE `sys_grant` SET `permission_id` = ? WHERE `permission_id` = ?', [old_id, new_id])
      await queryRunner.query('UPDATE `sys_tenant_menu` SET `permission_id` = ? WHERE `permission_id` = ?', [old_id, new_id])
      await queryRunner.query('UPDATE `sys_role_permission` SET `permission_id` = ? WHERE `permission_id` = ?', [old_id, new_id])
    }
    await queryRunner.query(`DROP TABLE \`${MAP_TABLE}\``)
  }
}
