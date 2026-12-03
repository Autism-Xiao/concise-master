import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 登录滑块验证码开关（运行时可调）
 *
 * 与 MySQL 版本一致：新增平台级参数 feature.auth.captcha，默认开启（'true'）。
 * 仅平台可改（allow_tenant=0）；环境变量 CAPTCHA_ENABLED=false 仍可强制关闭。
 * ON CONFLICT 兜底重复执行。
 */
export class CaptchaFeatureSwitch1795180000000 implements MigrationInterface {
  name = 'CaptchaFeatureSwitch1795180000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO "sys_config" ("config_key", "config_value", "value_type", "config_group", "name", "remark", "is_builtin", "allow_tenant", "del_flag", "created_at", "updated_at")
       SELECT 'feature.auth.captcha', 'true', 'boolean', 'security', '登录滑块验证码',
              '登录页滑块人机校验；关闭后登录不再要求验证码。环境变量 CAPTCHA_ENABLED=false 可强制关闭（部署级总闸）',
              1, 0, 0, now(), now()
       WHERE NOT EXISTS (SELECT 1 FROM "sys_config" WHERE "config_key" = 'feature.auth.captcha' AND "tenant_id" = 0)`
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "sys_config" WHERE "config_key" = 'feature.auth.captcha'`)
  }
}
