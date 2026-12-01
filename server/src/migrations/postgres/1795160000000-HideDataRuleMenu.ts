import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 数据规则已内嵌到「用户管理 → 数据规则」Tab，侧边栏独立菜单下掉。
 *
 * 与 1795100000000 中「授权管理」的处理一致：hidden=1 只从菜单树里隐藏，
 * 保留节点与权限码 system:rule:list / system:rule:write，内嵌页仍能按权限显示。
 * 真删节点会让角色丢权限码、内嵌页打不开，所以不采用物理删除。
 */
const MENU_IDS = ['menu_data_rule', 'menu_data_rule_write']

export class HideDataRuleMenu1795160000000 implements MigrationInterface {
  name = 'HideDataRuleMenu1795160000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "sys_permission" SET "hidden" = 1, "update_time" = now() WHERE "id" = ANY($1::varchar[])`,
      [MENU_IDS]
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "sys_permission" SET "hidden" = 0, "update_time" = now() WHERE "id" = ANY($1::varchar[])`,
      [MENU_IDS]
    )
  }
}
