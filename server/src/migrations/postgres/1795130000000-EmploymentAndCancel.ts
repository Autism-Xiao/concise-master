import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * 用户新增「在职/离职」与「账户注销」两组正交状态
 *
 * - employment_status：1 在职 / 2 离职；离职联动冻结 status=2 + 踢会话，复职恢复 status=1
 * - cancel_status：0 正常 / 1 已注销；与 del_flag 正交，注销账号不进回收站、不可恢复，
 *   登录门禁单独拦截。注销时脱敏手机号/邮箱/姓名，保留审计行与创建人名字快照。
 */
export class EmploymentAndCancel1795130000000 implements MigrationInterface {
  name = 'EmploymentAndCancel1795130000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sys_user" ADD COLUMN IF NOT EXISTS "employment_status" smallint NOT NULL DEFAULT 1`)
    await queryRunner.query(`ALTER TABLE "sys_user" ADD COLUMN IF NOT EXISTS "resigned_at" timestamp DEFAULT NULL`)
    await queryRunner.query(`ALTER TABLE "sys_user" ADD COLUMN IF NOT EXISTS "cancel_status" smallint NOT NULL DEFAULT 0`)
    await queryRunner.query(`ALTER TABLE "sys_user" ADD COLUMN IF NOT EXISTS "cancelled_at" timestamp DEFAULT NULL`)
    await queryRunner.query(`ALTER TABLE "sys_user" ADD COLUMN IF NOT EXISTS "cancel_reason" varchar(255) DEFAULT NULL`)
    await queryRunner.query(`COMMENT ON COLUMN "sys_user"."employment_status" IS '在职状态(1-在职,2-离职)'`)
    await queryRunner.query(`COMMENT ON COLUMN "sys_user"."resigned_at" IS '离职时间(复职后清空)'`)
    await queryRunner.query(`COMMENT ON COLUMN "sys_user"."cancel_status" IS '注销状态(0-正常,1-已注销);注销不进回收站不可恢复'`)
    await queryRunner.query(`COMMENT ON COLUMN "sys_user"."cancelled_at" IS '注销时间'`)
    await queryRunner.query(`COMMENT ON COLUMN "sys_user"."cancel_reason" IS '注销原因'`)
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sys_user" DROP COLUMN IF EXISTS "cancel_reason"`)
    await queryRunner.query(`ALTER TABLE "sys_user" DROP COLUMN IF EXISTS "cancelled_at"`)
    await queryRunner.query(`ALTER TABLE "sys_user" DROP COLUMN IF EXISTS "cancel_status"`)
    await queryRunner.query(`ALTER TABLE "sys_user" DROP COLUMN IF EXISTS "resigned_at"`)
    await queryRunner.query(`ALTER TABLE "sys_user" DROP COLUMN IF EXISTS "employment_status"`)
  }
}
