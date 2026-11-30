import { ApiProperty } from '@nestjs/swagger'
import { IsIn } from 'class-validator'

/**
 * 设离职 / 复职：1 在职 / 2 离职。
 * 离职会联动冻结账号（status=2）+ 踢掉全部在线会话；复职恢复为正常。
 */
export class UpdateEmploymentStatusDto {
  @ApiProperty({ description: '目标在职状态：1 在职（复职）/ 2 离职', enum: [1, 2], example: 2 })
  @IsIn([1, 2], { message: '在职状态只允许 1（在职）或 2（离职）' })
  employmentStatus!: number
}
