import { ApiBody, ApiConsumes, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

export class ExportQueryDto {
  @ApiPropertyOptional({ enum: ['csv', 'xlsx'] })
  @IsOptional()
  @IsIn(['csv', 'xlsx'])
  format?: 'csv' | 'xlsx';

  @IsOptional()
  @IsDateString({ strict: true })
  from?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  to?: string;
}

export class ImportQueryDto {
  /** Validate and count without writing anything */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  dryRun?: boolean;

  /** Memberships only, when the file has no expiry date: how many days they last from the first visit */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(366)
  validDays?: number;

  /** Memberships only, when the file has no expiry date: the last day (yyyy-MM-dd) of those already over by validDays, or of all without it */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  validUntil?: string;
}

export class ImportErrorDto {
  row: number;
  message: string;
}

export class ImportColumnsDto {
  /** Columns the import reads */
  recognized: string[];
  /** Columns of the file that are not used */
  ignored: string[];
}

export class ImportResultDto {
  jobId: string;
  dryRun: boolean;
  total: number;
  created: number;
  updated: number;
  skipped: number;
  /** Rows that were not imported, with the reason and the line number in the file */
  errors: ImportErrorDto[];
  /** What to know about the import as a whole (matched plans, memberships that have expired, …) */
  notes: string[];
  columns: ImportColumnsDto;
}

export class ImportJobDto {
  id: string;
  source: string;
  fileName: string | null;
  status: string;
  dryRun: boolean;
  totalRows: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  @ApiPropertyOptional({ type: 'array', items: { type: 'object', additionalProperties: true } })
  errors: unknown;
  createdAt: Date;
  finishedAt: Date | null;
}
