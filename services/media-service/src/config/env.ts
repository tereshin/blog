import { baseEnvSchema, defineEnv, rejectPlaceholders } from '@blog/config'
import { z } from 'zod'

const EnvSchema = baseEnvSchema.extend({
  NATS_URL: z.string().min(1).default('nats://localhost:4222'),
  HTTP_PORT: z.coerce.number().int().positive().default(3006),
  DATABASE_URL: z.string().min(1),
  SERVICE_JWT_PUBLIC_KEY: z.string().min(1),
  /** Каталог хранилища на диске сервера (том Docker в Compose). */
  MEDIA_STORAGE_DIR: z.string().min(1).default('/data/media'),
  /** Публичный адрес файлов с диска: gateway отдаёт их по пути `/media/*`. */
  S3_PUBLIC_URL: z.url(),
  /**
   * Ключ шифрования сохранённых ключей S3 (R2). При переходе с MinIO — прежнее значение
   * MINIO_ROOT_PASSWORD: раньше ключ брался из него, и сохранённые настройки иначе не расшифровать.
   */
  MEDIA_SETTINGS_ENCRYPTION_KEY: z.string().min(8),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
})

export type Env = z.infer<typeof EnvSchema>

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const env = defineEnv(EnvSchema, source)
  rejectPlaceholders(env, ['DATABASE_URL', 'MEDIA_SETTINGS_ENCRYPTION_KEY'])
  return env
}

const MigrateEnvSchema = baseEnvSchema.extend({ DATABASE_URL: z.string().min(1) })

export function loadMigrateEnv(source: Record<string, string | undefined> = process.env): z.infer<typeof MigrateEnvSchema> {
  const env = defineEnv(MigrateEnvSchema, source)
  rejectPlaceholders(env, ['DATABASE_URL'])
  return env
}

const SeedEnvSchema = baseEnvSchema.extend({
  DATABASE_URL: z.string().min(1),
  MEDIA_STORAGE_DIR: z.string().min(1).default('/data/media'),
  S3_PUBLIC_URL: z.url(),
  SUPERADMIN_EMAIL: z.email(),
})

export type SeedEnv = z.infer<typeof SeedEnvSchema>

/** Первая проверка seed: только `APP_ENV`, чтобы в prod задача завершилась до чтения остального окружения. */
export function loadSeedAppEnv(source: Record<string, string | undefined> = process.env): z.infer<typeof baseEnvSchema> {
  return defineEnv(baseEnvSchema, source)
}

/** Одноразовая задача seed: база, хранилище на диске и те же публичные адреса, что у статей. */
export function loadSeedEnv(source: Record<string, string | undefined> = process.env): SeedEnv {
  const env = defineEnv(SeedEnvSchema, source)
  rejectPlaceholders(env, ['DATABASE_URL'])
  return env
}

const ImportEnvSchema = baseEnvSchema.extend({
  MEDIA_STORAGE_DIR: z.string().min(1).default('/data/media'),
  IMPORT_S3_ENDPOINT: z.url(),
  IMPORT_S3_BUCKET: z.string().min(1).default('media'),
  IMPORT_S3_REGION: z.string().min(1).default('us-east-1'),
  IMPORT_S3_ACCESS_KEY: z.string().min(1),
  IMPORT_S3_SECRET_KEY: z.string().min(1),
})

export type ImportEnv = z.infer<typeof ImportEnvSchema>

/** Одноразовый перенос файлов из прежнего S3 (MinIO) на диск: источник — переменные IMPORT_S3_*. */
export function loadImportEnv(source: Record<string, string | undefined> = process.env): ImportEnv {
  const env = defineEnv(ImportEnvSchema, source)
  rejectPlaceholders(env, ['IMPORT_S3_ACCESS_KEY', 'IMPORT_S3_SECRET_KEY'])
  return env
}
