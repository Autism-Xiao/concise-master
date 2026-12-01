import { useEffect, useMemo, useState } from 'react'
import { AppFormDialog } from '@/components/app-form-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { FieldError, intRange, requiredWith, maxLength, useFieldErrors } from '@/lib/form-validation'
import { toast } from 'sonner'
import { toastError } from '@/lib/toast-error'
import { fetchDataRuleResources, previewDataRule, type DataRule, type DataRuleResource, type DataRuleWritePayload } from '../api'

interface DataRuleFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** null 表示新增 */
  rule: DataRule | null
  onSubmit: (values: DataRuleWritePayload) => void
}

interface FormState {
  name: string
  resource: string
  action: string
  ruleField: string
  ruleOperator: string
  ruleValue: string
  ruleEffect: string
  priority: number
}

const emptyForm: FormState = {
  name: '',
  resource: 'biz_order',
  action: 'all',
  ruleField: '',
  ruleOperator: 'eq',
  ruleValue: '',
  ruleEffect: 'allow',
  priority: 100
}

const ACTION_ITEMS: Record<string, string> = { all: '读写通用', read: '仅查询', write: '仅新增/修改', delete: '仅删除' }
const OPERATOR_ITEMS: Record<string, string> = {
  eq: '等于',
  ne: '不等于',
  gt: '大于',
  gte: '大于等于',
  lt: '小于',
  lte: '小于等于',
  in: '属于列表',
  not_in: '不属于列表',
  like: '包含',
  self: '是本人（归属列）',
  dept: '属本人部门（归属列）'
}
const EFFECT_ITEMS: Record<string, string> = { allow: '允许（可见）', deny: '拒绝（排除）' }

/** 常用模板：避免每个管理员都从「字段+运算符+变量」开始理解规则 */
const RULE_TEMPLATES: Array<{ label: string; needsOwner: boolean; patch: Partial<FormState> }> = [
  { label: '仅看本人', needsOwner: true, patch: { ruleOperator: 'self', ruleValue: '', ruleEffect: 'allow' } },
  { label: '仅看本部门', needsOwner: true, patch: { ruleOperator: 'dept', ruleValue: '', ruleEffect: 'allow' } },
  {
    label: '排除指定状态',
    needsOwner: false,
    patch: { ruleOperator: 'ne', ruleValue: '9', ruleEffect: 'deny' }
  },
  {
    label: '只看已启用',
    needsOwner: false,
    patch: { ruleField: 'status', ruleOperator: 'eq', ruleValue: '1', ruleEffect: 'allow' }
  }
]

export function DataRuleFormDialog({ open, onOpenChange, rule, onSubmit }: DataRuleFormDialogProps) {
  const [form, setForm] = useState<FormState>(() =>
    rule
      ? {
          name: rule.name,
          resource: rule.resource,
          action: rule.action,
          ruleField: rule.ruleField,
          ruleOperator: rule.ruleOperator,
          ruleValue: rule.ruleValue ?? '',
          ruleEffect: rule.ruleEffect,
          priority: rule.priority
        }
      : emptyForm
  )
  const [resources, setResources] = useState<DataRuleResource[]>([])
  const { errors, runValidation, clearError } = useFieldErrors()

  useEffect(() => {
    fetchDataRuleResources().then(setResources).catch(() => setResources([]))
  }, [])

  const resourceItems = useMemo(
    () => Object.fromEntries(resources.map(item => [item.code, item.label])),
    [resources]
  )
  const selectedResource = resources.find(item => item.code === form.resource)
  /** 无归属列的资源（如供应商）不提供 self/dept，避免保存后规则被丢弃变成「一条都看不到」 */
  const availableOperators = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(OPERATOR_ITEMS).filter(([key]) =>
          selectedResource?.ownerColumn ? true : !['self', 'dept'].includes(key)
        )
      ),
    [selectedResource?.ownerColumn]
  )

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm(prev => ({ ...prev, [key]: value }))
    clearError(key as string)
  }

  const changeResource = (resource: string) => {
    const next = resources.find(item => item.code === resource)
    setForm(prev => ({
      ...prev,
      resource,
      ruleOperator: !next?.ownerColumn && ['self', 'dept'].includes(prev.ruleOperator) ? 'eq' : prev.ruleOperator
    }))
    clearError('resource')
  }

  const applyTemplate = (patch: Partial<FormState>) => {
    setForm(prev => ({ ...prev, ...patch }))
  }

  const handlePreview = async () => {
    try {
      const result = await previewDataRule({
        name: form.name || '试运行',
        resource: form.resource,
        action: form.action,
        ruleField: form.ruleField.trim() || selectedResource?.ownerColumn || 'id',
        ruleOperator: form.ruleOperator,
        ruleValue: form.ruleValue.trim() || null,
        ruleEffect: form.ruleEffect,
        priority: form.priority
      })
      toast.success(`试运行：当前可见 ${result.total} 条，应用规则后 ${result.matched} 条`)
    } catch (error) {
      toastError(error)
    }
  }

  const needsValue = !['self', 'dept'].includes(form.ruleOperator)

  const handleSubmit = () => {
    const rules = {
      name: [requiredWith('规则名称', maxLength(100, '规则名称'))],
      resource: [requiredWith('资源')],
      ruleField: [requiredWith('过滤字段')],
      priority: [intRange(0, 9999, '优先级')],
      ...(needsValue && !['in', 'not_in', 'like'].includes(form.ruleOperator) ? {} : {})
    }
    if (!runValidation(rules, form)) return
    onSubmit({
      name: form.name.trim(),
      resource: form.resource.trim(),
      action: form.action,
      ruleField: form.ruleField.trim(),
      ruleOperator: form.ruleOperator,
      ruleValue: form.ruleValue.trim() || null,
      ruleEffect: form.ruleEffect,
      priority: form.priority
    })
  }

  return (
    <AppFormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={rule ? '编辑数据权限' : '新增数据权限'}
      description="规则只控制「能看到哪些行」，不改变菜单与按钮；通用规则作基线，精确规则按效果叠加。"
      size="lg"
      formId="data-rule-form"
      onSubmit={handleSubmit}
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground mr-1 text-xs">快速模板</span>
          {RULE_TEMPLATES.map(template => (
            <Button
              key={template.label}
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={template.needsOwner && !selectedResource?.ownerColumn}
              onClick={() => applyTemplate(template.patch)}
            >
              {template.label}
            </Button>
          ))}
        </div>
        {selectedResource && !selectedResource.ownerColumn && (
          <p className="text-amber-600 dark:text-amber-400 text-xs">
            该资源没有归属列，不支持「仅看本人 / 仅看本部门」；请按字段条件配置。
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="rule-name">规则名称</Label>
          <Input
            id="rule-name"
            value={form.name}
            onChange={e => set('name', e.target.value)}
            placeholder="如：订单_读_全部"
            maxLength={100}
            aria-invalid={!!errors.name}
          />
          <FieldError message={errors.name} />
        </div>
        <div className="space-y-2">
          <Label>资源</Label>
          <Select value={form.resource || undefined} items={resourceItems} onValueChange={changeResource}>
            <SelectTrigger>
              <SelectValue placeholder="选择资源" />
            </SelectTrigger>
            <SelectContent>
              {resources.length === 0 && (
                <p className="text-muted-foreground px-2 py-4 text-center text-xs">暂无可用资源</p>
              )}
              {resources.map(item => (
                <SelectItem key={item.code} value={item.code}>
                  {item.label}（{item.code}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError message={errors.resource} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label>作用动作</Label>
          <Select value={form.action} items={ACTION_ITEMS} onValueChange={value => set('action', value)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(ACTION_ITEMS).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">「看全部、只改自己」配两条：read 全量 + write self。</p>
        </div>
        <div className="space-y-2">
          <Label>效果</Label>
          <Select value={form.ruleEffect} items={EFFECT_ITEMS} onValueChange={value => set('ruleEffect', value)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(EFFECT_ITEMS).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="rule-field">过滤字段（实体属性名）</Label>
          <Input
            id="rule-field"
            value={form.ruleField}
            onChange={e => set('ruleField', e.target.value)}
            placeholder="如 id / createBy / amount"
            list="data-rule-field-options"
            aria-invalid={!!errors.ruleField}
          />
          <datalist id="data-rule-field-options">
            {(selectedResource?.fields ?? []).map(field => (
              <option key={field} value={field} />
            ))}
          </datalist>
          <p className="text-muted-foreground text-xs">
            必须是实体属性名；self / dept 会自动落到归属列
            {selectedResource ? ` ${selectedResource.ownerColumn}` : '（创建人）'}。
            {selectedResource && `可选字段：${selectedResource.fields.join(' / ') || '（暂无）'}`}
          </p>
          <FieldError message={errors.ruleField} />
        </div>
        <div className="space-y-2">
          <Label>运算符</Label>
          <Select value={form.ruleOperator} items={availableOperators} onValueChange={value => set('ruleOperator', value)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(availableOperators).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}（{value}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="rule-value">规则值</Label>
          <Input
            id="rule-value"
            value={form.ruleValue}
            onChange={e => set('ruleValue', e.target.value)}
            placeholder={needsValue ? '如 100 / a,b,c / $user.id' : 'self / dept 无需填写'}
            disabled={!needsValue}
          />
          <p className="text-muted-foreground text-xs">支持 $user.id、$user.deptIds；in / not_in 用逗号分隔。</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="rule-priority">优先级（数值小的 allow 先生效）</Label>
          <Input
            id="rule-priority"
            type="number"
            min={0}
            max={9999}
            value={form.priority}
            onChange={e => set('priority', Number(e.target.value) || 0)}
            aria-invalid={!!errors.priority}
          />
          <FieldError message={errors.priority} />
        </div>
      </div>

      <div className="border-border/60 flex items-center justify-between border-t pt-3">
        <p className="text-muted-foreground text-xs">试运行按当前用户统计，保存前先看影响行数。</p>
        <Button type="button" variant="outline" size="sm" onClick={handlePreview}>
          试运行
        </Button>
      </div>
    </AppFormDialog>
  )
}
