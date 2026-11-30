import {MigrationInterface, QueryRunner} from "typeorm";

/**
 * 用户新增「在职/离职」与「账户注销」两组正交状态（MySQL 版）
 * - employment_status：1 在职 / 2 离职；离职联动冻结 status=2 + 踢会话，复职恢复 status=1
 * - cancel_status：0 正常 / 1 已注销；与 del_flag 正交，注销账号不进回收站、不可恢复
 */
export class EmploymentAndCancel1795130000000 implements MigrationInterface {
  name = 'EmploymentAndCancel1795130000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('sys_user', 'employment_status'))) {
      await queryRunner.query(`ALTER TABLE \`sys_user\` ADD COLUMN \`employment_status\` smallint NOT NULL DEFAULT 1 COMMENT '在职状态(1-在职,2-离职)'`)
    }
    if (!(await queryRunner.hasColumn('sys_user', 'resigned_at'))) {
      await queryRunner.query(`ALTER TABLE \`sys_user\` ADD COLUMN \`resigned_at\` datetime DEFAULT NULL COMMENT '离职时间(复职后清空)'`)
    }
    if (!(await queryRunner.hasColumn('sys_user', 'cancel_status'))) {
      await queryRunner.query(`ALTER TABLE \`sys_user\` ADD COLUMN \`cancel_status\` smallint NOT NULL DEFAULT 0 COMMENT '注销状态(0-正常,1-已注销);注销不进回收站不可恢复'`)
    }
    if (!(await queryRunner.hasColumn('sys_user', 'cancelled_at'))) {
      await queryRunner.query(`ALTER TABLE \`sys_user\` ADD COLUMN \`cancelled_at\` datetime DEFAULT NULL COMMENT '注销时间'`)
    }
    if (!(await queryRunner.hasColumn('sys_user', 'cancel_reason'))) {
      await queryRunner.query(`ALTER TABLE \`sys_user\` ADD COLUMN \`cancel_reason\` varchar(255) DEFAULT NULL COMMENT '注销原因'`)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('sys_user', 'cancel_reason')) {
      await queryRunner.query(`ALTER TABLE \`sys_user\` DROP COLUMN \`cancel_reason\``)
    }
    if (await queryRunner.hasColumn('sys_user', 'cancelled_at')) {
      await queryRunner.query(`ALTER TABLE \`sys_user\` DROP COLUMN \`cancelled_at\``)
    }
    if (await queryRunner.hasColumn('sys_user', 'cancel_status')) {
      await queryRunner.query(`ALTER TABLE \`sys_user\` DROP COLUMN \`cancel_status\``)
    }
    if (await queryRunner.hasColumn('sys_user', 'resigned_at')) {
      await queryRunner.query(`ALTER TABLE \`sys_user\` DROP COLUMN \`resigned_at\``)
    }
    if (await queryRunner.hasColumn('sys_user', 'employment_status')) {
      await queryRunner.query(`ALTER TABLE \`sys_user\` DROP COLUMN \`employment_status\``)
    }
  }
}
