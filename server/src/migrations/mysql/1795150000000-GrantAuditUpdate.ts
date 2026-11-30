import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * sys_grant 补「最后修改人」审计（MySQL 版）
 * 与 PG 版同构，详见 postgres/1795150000000。
 */
export class GrantAuditUpdate1795150000000 implements MigrationInterface {
  name = 'GrantAuditUpdate1795150000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE \`sys_grant\` ADD COLUMN IF NOT EXISTS \`update_by\` varchar(32) NULL COMMENT '最后修改人'`
    )
    await queryRunner.query(
      `ALTER TABLE \`sys_grant\` ADD COLUMN IF NOT EXISTS \`update_by_name\` varchar(64) NULL COMMENT '最后修改人名字快照'`
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE \`sys_grant\` DROP COLUMN IF EXISTS \`update_by_name\``)
    await queryRunner.query(`ALTER TABLE \`sys_grant\` DROP COLUMN IF EXISTS \`update_by\``)
  }
}
