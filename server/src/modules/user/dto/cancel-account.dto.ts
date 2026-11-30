import { ApiProperty } from '@nestjs/swagger'
import { IsString, MaxLength, MinLength } from 'class-validator'

/** 账户注销：不可恢复，需填原因；注销后脱敏、踢会话、禁登录、不进回收站 */
export class CancelAccountDto {
  @ApiProperty({ description: '注销原因（必填，审计留痕）', example: '员工离职，账号作废' })
  @IsString()
  @MinLength(2, { message: '注销原因至少 2 个字' })
  @MaxLength(255)
  reason!: string
}
