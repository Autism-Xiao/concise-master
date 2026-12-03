import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { getMfaPending } from '@/lib/mfa-pending'

/**
 * 平台超管强制 2FA 引导弹窗
 *
 * 与「强制改密」不同：策略只拦平台级操作，账号仍能登录浏览，所以这里允许关闭，
 * 关闭后本次进入系统不再打扰（下次登录/刷新会再提醒）。
 * 「去绑定」直接跳账户页的两步验证卡片；绑定成功后刷新令牌，
 * payload 里的 mfaPending 消失，弹窗与平台级操作限制一并解除。
 */
export function MfaPendingDialog() {
  const navigate = useNavigate()
  const [dismissed, setDismissed] = useState(false)
  // 每次渲染读一次令牌：绑定成功刷新令牌后（或切号后）会重新计算
  const pending = !dismissed && getMfaPending()

  return (
    <Dialog
      open={pending}
      onOpenChange={open => {
        if (!open) setDismissed(true)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5 text-amber-500" />
            请先绑定两步验证
          </DialogTitle>
          <DialogDescription>
            平台已要求超级管理员启用两步验证。绑定前你仍可浏览系统，但新建租户、调整套餐、查看平台监控等平台级操作会被拦截；绑定后这些功能立即恢复。
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={() => setDismissed(true)}>
            稍后再说
          </Button>
          <Button
            onClick={() => {
              setDismissed(true)
              void navigate({ to: '/settings/account' })
            }}
          >
            去绑定
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
