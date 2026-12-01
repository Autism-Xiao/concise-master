import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 数据规则已内嵌到「用户管理 → 数据规则」Tab，侧边栏独立菜单下掉。
 * 语义见 postgres 同名迁移：hidden=1 只隐藏菜单，保留权限码供内嵌页使用。
 */
const MENU_IDS = ['menu_data_rule', 'menu_data_rule_write']

export class HideDataRuleMenu1795160000000 implements MigrationInterface {
  name = 'HideDataRuleMenu1795160000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const marks = MENU_IDS.map(() => '?').join(',')
    await queryRunner.query(
      `UPDATE \`sys_permission\` SET \`hidden\` = 1, \`update_time\` = NOW() WHERE \`id\` IN (${marks})`,
      MENU_IDS
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const marks = MENU_IDS.map(() => '?').join(',')
    await queryRunner.query(
      `UPDATE \`sys_permission\` SET \`hidden\` = 0, \`update_time\` = NOW() WHERE \`id\` IN (${marks})`,
      MENU_IDS
    )
  }
}
