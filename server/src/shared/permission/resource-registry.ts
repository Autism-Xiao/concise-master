/**
 * 数据规则资源注册表（底座元数据）
 *
 * 职责：集中声明「系统有哪些资源可被数据规则约束」，供前端资源下拉与字段提示使用。
 *
 * 边界（重要）：
 * - 这里是「展示元数据」，不参与行级过滤判定。真正的字段白名单仍由各业务 service
 *   从自己的实体 metadata 生成（见 customer.service.ts 的 policyFields），避免双重真相源。
 * - 新增一个可配规则的业务模块：在这里加一行 + 业务 service 接入 applyRowScope，
 *   前端下拉自动出现该资源，无需改前端代码。
 * - ownerColumn 是 self / dept 运算符落到的归属列，需与业务 service 传入的一致。
 */

export interface ResourceDefinition {
  /** 前端展示名 */
  label: string
  /**
   * self / dept 运算符使用的归属列（实体属性名）。
   * null = 该资源没有归属列，禁止配置 self/dept 规则（如供应商表无 createBy）。
   */
  ownerColumn: string | null
}

/** 资源标识 = 实体表名，dataSource 元数据按表名解析 */
export const RESOURCE_REGISTRY: Record<string, ResourceDefinition> = {
  customer: { label: '客户', ownerColumn: 'createBy' },
  biz_order: { label: '订单', ownerColumn: 'createBy' },
  supplier: { label: '供应商', ownerColumn: null }
}

/** 平台内部字段：不暴露给规则配置（避免误用租户/软删列） */
const INTERNAL_FIELDS = new Set(['tenantId', 'delFlag'])

/** 资源对外形态（接口返回） */
export interface ResourceOption {
  code: string
  label: string
  /** null = 无归属列，前端应禁用 self/dept 运算符 */
  ownerColumn: string | null
  /** 可被规则引用的实体属性名（从 metadata 自动取，过滤掉平台字段） */
  fields: string[]
}

/** 从 TypeORM 元数据解析资源字段；实体未加载时返回空数组而非抛错 */
export function resolveResourceFields(
  findMetadata: (resource: string) => { columns: Array<{ propertyName: string }> } | undefined,
  resource: string
): string[] {
  const metadata = findMetadata(resource)
  if (!metadata) return []
  return metadata.columns
    .map(column => column.propertyName)
    .filter(field => !INTERNAL_FIELDS.has(field))
}
