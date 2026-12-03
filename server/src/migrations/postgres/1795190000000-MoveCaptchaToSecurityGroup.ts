import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 与 MySQL 版本一致：feature.auth.captcha 归入 security 分组。
 * 参数 id 在 security 组内最大，列表按 config_group,id 排序即为分组最后一项。
 */
export class MoveCaptchaToSecurityGroup1795190000000 implements MigrationInterface {
  name = 'MoveCaptchaToSecurityGroup1795190000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "sys_config" SET "config_group" = 'security' WHERE "config_key" = 'feature.auth.captcha' AND "tenant_id" = 0`
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "sys_config" SET "config_group" = 'feature' WHERE "config_key" = 'feature.auth.captcha' AND "tenant_id" = 0`
    )
  }
}
