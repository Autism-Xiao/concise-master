import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * sys_grant 补「最后修改人」审计（PG 版）
 *
 * 此前只有 grant_by（最初授权人），修改/收回时无法区分谁动的手；
 * 通用名字快照迁移（1795090000000）只覆盖有 create_by 的表，sys_grant 用的是
 * grant_by，因此不在其列。这里显式补 update_by + update_by_name。
 */
export class GrantAuditUpdate1795150000000 implements MigrationInterface {
  name = 'GrantAuditUpdate1795150000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sys_grant" ADD COLUMN IF NOT EXISTS "update_by" varchar(32) NULL`)
    await queryRunner.query(`ALTER TABLE "sys_grant" ADD COLUMN IF NOT EXISTS "update_by_name" varchar(64) NULL`)
    await queryRunner.query(
      `COMMENT ON COLUMN "sys_grant"."update_by" IS '最后修改人（授权人 grant_by 保留最初授权人）'`
    )
    await queryRunner.query(
      `COMMENT ON COLUMN "sys_grant"."update_by_name" IS '最后修改人名字快照（改名不影响历史）'`
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sys_grant" DROP COLUMN IF EXISTS "update_by_name"`)
    await queryRunner.query(`ALTER TABLE "sys_grant" DROP COLUMN IF EXISTS "update_by"`)
  }
}
