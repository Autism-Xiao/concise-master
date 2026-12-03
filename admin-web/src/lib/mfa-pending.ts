import { getAccessToken } from '@/lib/auth'

/**
 * 平台超管是否处于「必须先绑定两步验证」状态
 *
 * 后端在 `security.platformAdmin.require2fa` 开启且超管未绑定 TOTP 时，
 * 会在 JWT payload 里写入 mfaPending=true，PermsGuard 据此拦掉平台级操作。
 * 这里直接从令牌解析，好处是绑定成功后刷新令牌标记自然消失，
 * 不需要额外维护一份与令牌可能不同步的本地状态。
 *
 * 只读取 payload（JWT 签名段不参与），不做验签——前端只用它决定要不要弹引导，
 * 真正的权限判定始终在后端。
 */
export function getMfaPending(): boolean {
  const token = getAccessToken()
  if (!token) return false
  try {
    const segment = token.split('.')[1]
    if (!segment) return false
    // JWT 用 base64url，atob 需要标准 base64；长度按 4 补齐
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    const bytes = Uint8Array.from(atob(padded), char => char.charCodeAt(0))
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as { mfaPending?: unknown }
    return payload.mfaPending === true
  } catch {
    // 令牌格式异常时不弹引导，避免登录流程被一个解析错误卡住
    return false
  }
}
