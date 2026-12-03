import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 登录滑块验证码参数归入「安全策略」分组，排在分组末尾。
 *
 * 179518 初次落地时放在 feature 分组；按安全产品的归类口径，验证码属于登录安全策略，
 * 与密码策略、登录失败锁定、平台管理员强制 2FA 同组更合理。
 * 参数 id=36 在 security 组内已最大（原最大 35），列表按 config_group,id 排序即自然排在最后。
 *
 * 重复执行无副作用。
 */
export class MoveCaptchaToSecurityGroup1795190000000 implements MigrationInterface {
  name = 'MoveCaptchaToSecurityGroup1795190000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "UPDATE sys_config SET config_group = 'security' WHERE config_key = 'feature.auth.captcha' AND tenant_id = 0"
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "UPDATE sys_config SET config_group = 'feature' WHERE config_key = 'feature.auth.captcha' AND tenant_id = 0"
    )
  }
}
