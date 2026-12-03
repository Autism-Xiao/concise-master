import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 登录滑块验证码开关（运行时可调）
 *
 * feature.auth.captcha —— 新增平台级系统参数，默认开启（'true'）。
 * - 参数配置页可随时开/关，无需重启服务；多实例最多 30 秒缓存延迟。
 * - 环境变量 CAPTCHA_ENABLED 保留为部署级总闸（默认 true）：为 false 时强制关闭。
 * - 登录发生在租户上下文建立之前，故 allow_tenant = 0（仅平台可改，无租户覆盖）。
 *
 * WHERE NOT EXISTS 保证重复执行安全（升级脚本重跑不会撞联合唯一键）。
 */
export class CaptchaFeatureSwitch1795180000000 implements MigrationInterface {
  name = 'CaptchaFeatureSwitch1795180000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO sys_config (config_key, config_value, value_type, config_group, name, remark, is_builtin, allow_tenant, del_flag, created_at, updated_at)
       SELECT 'feature.auth.captcha', 'true', 'boolean', 'security', '登录滑块验证码',
              '登录页滑块人机校验；关闭后登录不再要求验证码。环境变量 CAPTCHA_ENABLED=false 可强制关闭（部署级总闸）',
              1, 0, 0, NOW(), NOW()
       FROM DUAL
       WHERE NOT EXISTS (SELECT 1 FROM sys_config WHERE config_key = 'feature.auth.captcha' AND tenant_id = 0)`
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("DELETE FROM `sys_config` WHERE `config_key` = 'feature.auth.captcha'")
  }
}
