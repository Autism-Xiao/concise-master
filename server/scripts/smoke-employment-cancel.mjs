#!/usr/bin/env node
/**
 * 离职/复职 + 账户注销 冒烟（不依赖 HTTP 登录）
 *
 * 1. 建测试用户
 * 2. 设离职 → 断言 employment_status=2、status=2（联动冻结）
 * 3. 设复职 → 断言 employment_status=1、status=1（恢复）
 * 4. 注销 → 断言 cancel_status=1、status=2、手机号/邮箱已脱敏
 * 5. 断言注销后 setEmploymentStatus / setStatus(解冻) / restore 均被拒绝
 * 6. 清理测试数据（物理删除，避免污染）
 *
 * 用法：node scripts/smoke-employment-cancel.mjs
 */
import 'dotenv/config'

const { NestFactory } = await import('@nestjs/core')
const { AppModule } = await import('../dist/app.module.js')
const { UserService, USER_STATUS } = await import('../dist/modules/user/user.service.js')
const { getDataSourceToken } = await import('@nestjs/typeorm')

const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] })
const userService = app.get(UserService)
const ds = app.get(getDataSourceToken())

const username = 'smoke_empcancel_' + Date.now()
const assert = (cond, msg) => { if (!cond) throw new Error('断言失败：' + msg); console.log('  ✓ ' + msg) }

try {
  // 1. 建号
  const created = await userService.create({ username, realname: '冒烟测试员', phone: '13800138000', email: 'smoke@example.com', status: 1, roleIds: [] }, 'smoke')
  console.log(`1) 测试用户建号成功 id=${created.id}`)

  // 2. 离职
  const resigned = await userService.setEmploymentStatus(created.id, 2)
  assert(resigned.employmentStatus === 2 && resigned.status === USER_STATUS.FROZEN, '离职联动 employment=2 + status=2（冻结）')
  let row = await ds.query('SELECT employment_status, resigned_at, status FROM sys_user WHERE id = $1', [created.id])
  assert(Number(row[0].employment_status) === 2 && !!row[0].resigned_at, '离职时间与在职状态落库')

  // 3. 复职
  const active = await userService.setEmploymentStatus(created.id, 1)
  assert(active.employmentStatus === 1 && active.status === USER_STATUS.NORMAL, '复职恢复 employment=1 + status=1')
  row = await ds.query('SELECT employment_status, resigned_at FROM sys_user WHERE id = $1', [created.id])
  assert(Number(row[0].employment_status) === 1 && row[0].resigned_at === null, '复职清空离职时间')

  // 4. 注销
  const cancelled = await userService.cancelAccount(created.id, '冒烟测试注销')
  assert(!!cancelled.cancelledAt, '注销返回注销时间')
  row = await ds.query('SELECT cancel_status, status, phone, email, realname, cancel_reason FROM sys_user WHERE id = $1', [created.id])
  assert(Number(row[0].cancel_status) === 1 && Number(row[0].status) === 2, '注销落库 cancel_status=1 + status=2')
  assert(row[0].phone === null && row[0].email === null, '手机号/邮箱已脱敏')
  assert(row[0].realname === '冒**' && row[0].cancel_reason === '冒烟测试注销', '姓名脱敏保留首字 + 注销原因留痕')

  // 5. 终态不可逆转
  for (const [label, fn] of [
    ['注销后不可变更在职状态', () => userService.setEmploymentStatus(created.id, 1)],
    ['注销后不可解冻', () => userService.setStatus(created.id, USER_STATUS.NORMAL)],
    ['注销账号不在回收站（restore 拒绝）', () => userService.restore(created.id)]
  ]) {
    let rejected = false
    try { await fn() } catch (e) { rejected = true; console.log(`    拒绝原因：${e.message}`) }
    assert(rejected, label)
  }

  console.log('\n冒烟通过：离职联动冻结 / 复职恢复 / 注销终态不可逆 均正常')
} finally {
  // 物理清理测试数据
  await ds.query('DELETE FROM sys_user WHERE username = $1', [username])
  await app.close()
}
