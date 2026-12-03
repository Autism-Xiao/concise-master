import { registerAs, type ConfigType } from '@nestjs/config'

import { envBoolean } from '../global/env'

/**
 * 验证码配置命名空间（captcha.*）
 *
 * - enabled：部署级总闸，对应环境变量 CAPTCHA_ENABLED；默认 true（验证码默认开启）。
 *   运行时的开/关由系统参数 feature.auth.captcha（参数配置页可改）决定，两者同时为真才校验：
 *   - 正式开关：参数配置 → 功能开关 → 登录滑块验证码
 *   - 应急总闸：部署环境设 CAPTCHA_ENABLED=false，可一键强制关闭（例如 Redis 故障时临时放行登录）
 *
 * 说明：滑块验证码没有「明文 code」，原 debug 开关已随 svg-captcha 一起下线；
 * .env 里若还留着 CAPTCHA_DEBUG，会被忽略（不影响启动）。
 */
export const captchaConfig = registerAs('captcha', () => ({
  enabled: envBoolean('CAPTCHA_ENABLED', true)
}))

export type CaptchaConfig = ConfigType<typeof captchaConfig>
