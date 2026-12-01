import type { MigrationInterface, QueryRunner } from 'typeorm'

import { stableMenuId } from '../../shared/database/menu-id.util'

/**
 * 统一 sys_permission.id 为真正的 32 位十六进制字符串
 *
 * 背景：库里存在三类 id ——
 * 1. 历史种子/代码生成迁移写死的 menu_1 / menu_customer / grant_perm_list 等；
 * 2. 菜单管理「权限节点」用「父 id 前 28 位 + base36 时间片」拼出来的伪 32 位
 *    （如 2e9a47cda433ced772aa8ed144ff92rd —— 末尾的 rd 不是 hex）；
 * 3. BaseService 用 randomBytes(16).toString('hex') 生成的规范 id。
 *
 * 只有第 3 类才是统一格式。本迁移用确定性 md5('menu-id-v1:' + 旧 id) 把 1、2 类
 * 映射成 32 位 hex：确定性保证「从零跑迁移」与「先跑旧迁移再统一」得到同一批 id，
 * md5 只作 id 而非密码/签名，不存在安全用途。
 *
 * 引用面（已实测）：
 * - sys_role_permission.permission_id 有 FK ON UPDATE CASCADE，改主键会自动跟随；
 *   仍手动 UPDATE 一遍作兜底（若 FK 不存在则生效，已级联则匹配 0 行）。
 * - sys_grant / sys_tenant_menu 无 FK，必须显式更新，否则个人授权和租户套餐会断链。
 * - parent_id 无 FK，显式更新。
 *
 * 映射表 sys_menu_id_normalize_map 保留作审计/回滚凭据，down 按它反向还原。
 */
const MAP_TABLE = 'sys_menu_id_normalize_map'

export class NormalizeMenuIds1795170000000 implements MigrationInterface {
  name = 'NormalizeMenuIds1795170000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "${MAP_TABLE}" (
        "old_id" varchar(32) NOT NULL PRIMARY KEY,
        "new_id" varchar(32) NOT NULL UNIQUE,
        "created_at" timestamp NOT NULL DEFAULT now()
      )`
    )

    const legacy = (await queryRunner.query(
      `SELECT "id" FROM "sys_permission" WHERE "id" !~ '^[0-9a-f]{32}$'`
    )) as Array<{ id: string }>
    if (legacy.length === 0) return

    const pairs = legacy.map(row => ({ oldId: row.id, newId: stableMenuId(row.id) }))

    // md5 撞到已有 id 时宁可中止，也不要静默覆盖菜单或授权
    for (const { newId } of pairs) {
      const hit = await queryRunner.query(`SELECT 1 FROM "sys_permission" WHERE "id" = $1 LIMIT 1`, [newId])
      if (hit.length > 0) {
        throw new Error(`菜单 id 规范化中止：目标 id 已存在 ${newId}`)
      }
    }

    for (const { oldId, newId } of pairs) {
      await queryRunner.query(
        `INSERT INTO "${MAP_TABLE}" ("old_id", "new_id") VALUES ($1, $2)
         ON CONFLICT ("old_id") DO NOTHING`,
        [oldId, newId]
      )
    }

    // 1) 先改主键（role_permission 的 FK CASCADE 会自动跟随）
    // 2) 再修无 FK 的引用：parent_id / sys_grant / sys_tenant_menu
    // 3) 最后兜底修 sys_role_permission（已级联时命中 0 行）
    for (const { oldId, newId } of pairs) {
      await queryRunner.query(`UPDATE "sys_permission" SET "id" = $1, "update_time" = now() WHERE "id" = $2`, [newId, oldId])
    }
    for (const { oldId, newId } of pairs) {
      await queryRunner.query(`UPDATE "sys_permission" SET "parent_id" = $1 WHERE "parent_id" = $2`, [newId, oldId])
      await queryRunner.query(`UPDATE "sys_grant" SET "permission_id" = $1 WHERE "permission_id" = $2`, [newId, oldId])
      await queryRunner.query(`UPDATE "sys_tenant_menu" SET "permission_id" = $1 WHERE "permission_id" = $2`, [newId, oldId])
      await queryRunner.query(`UPDATE "sys_role_permission" SET "permission_id" = $1 WHERE "permission_id" = $2`, [newId, oldId])
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const exists = await queryRunner.query(
      `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1`,
      [MAP_TABLE]
    )
    if (exists.length === 0) return

    const pairs = (await queryRunner.query(
      `SELECT "old_id", "new_id" FROM "${MAP_TABLE}"`
    )) as Array<{ old_id: string; new_id: string }>
    // 反向同理：先主键再引用，FK CASCADE 跟随，其余显式兜底
    for (const { old_id, new_id } of pairs) {
      await queryRunner.query(`UPDATE "sys_permission" SET "id" = $1 WHERE "id" = $2`, [old_id, new_id])
    }
    for (const { old_id, new_id } of pairs) {
      await queryRunner.query(`UPDATE "sys_permission" SET "parent_id" = $1 WHERE "parent_id" = $2`, [old_id, new_id])
      await queryRunner.query(`UPDATE "sys_grant" SET "permission_id" = $1 WHERE "permission_id" = $2`, [old_id, new_id])
      await queryRunner.query(`UPDATE "sys_tenant_menu" SET "permission_id" = $1 WHERE "permission_id" = $2`, [old_id, new_id])
      await queryRunner.query(`UPDATE "sys_role_permission" SET "permission_id" = $1 WHERE "permission_id" = $2`, [old_id, new_id])
    }
    await queryRunner.query(`DROP TABLE "${MAP_TABLE}"`)
  }
}
