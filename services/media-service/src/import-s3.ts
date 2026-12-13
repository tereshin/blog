import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3'
import { createLogger } from '@blog/logger'
import { loadImportEnv } from './config/env.ts'
import { LocalStorage, isStorageKey } from './modules/media/index.ts'

/**
 * Одноразовая задача: копирует все объекты bucket прежнего хранилища по умолчанию (MinIO или другое S3)
 * в каталог MEDIA_STORAGE_DIR под теми же ключами. Повторный запуск пропускает уже скопированные файлы.
 * `node dist/import-s3.js`; источник задаётся переменными IMPORT_S3_*.
 */
const SERVICE = 'media-service'
const S3_TIMEOUT_MS = 60_000

async function main(): Promise<void> {
  const env = loadImportEnv()
  const logger = createLogger({ service: SERVICE })
  const storage = new LocalStorage(env.MEDIA_STORAGE_DIR)
  await storage.init()
  const client = new S3Client({
    endpoint: env.IMPORT_S3_ENDPOINT,
    region: env.IMPORT_S3_REGION,
    forcePathStyle: true,
    credentials: { accessKeyId: env.IMPORT_S3_ACCESS_KEY, secretAccessKey: env.IMPORT_S3_SECRET_KEY },
  })
  const counts = { copied: 0, existing: 0, skipped: 0 }
  try {
    let token: string | undefined
    do {
      const page = await client.send(
        new ListObjectsV2Command({ Bucket: env.IMPORT_S3_BUCKET, ContinuationToken: token }),
        { abortSignal: AbortSignal.timeout(S3_TIMEOUT_MS) },
      )
      for (const object of page.Contents ?? []) {
        const key = object.Key
        if (!key || key.startsWith('connection-tests/')) continue
        if (!isStorageKey(key)) {
          counts.skipped += 1
          logger.warn({ key }, 'ключ не подходит для хранилища на диске, объект пропущен')
          continue
        }
        const existing = await storage.open(key)
        if (existing) {
          existing.body.destroy()
          if (existing.size === object.Size) {
            counts.existing += 1
            continue
          }
        }
        const result = await client.send(new GetObjectCommand({ Bucket: env.IMPORT_S3_BUCKET, Key: key }), {
          abortSignal: AbortSignal.timeout(S3_TIMEOUT_MS),
        })
        if (!result.Body) throw new Error(`Пустой ответ для ${key}`)
        await storage.put({ key, body: await result.Body.transformToByteArray(), content_type: result.ContentType ?? '' })
        counts.copied += 1
        if (counts.copied % 100 === 0) logger.info(counts, 'перенос файлов идёт')
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined
    } while (token)
  } finally {
    client.destroy()
  }
  logger.info(counts, 'перенос файлов завершён')
  if (counts.skipped > 0) process.exitCode = 2
}

main().catch((error: unknown) => {
  process.stderr.write(`${SERVICE}: перенос файлов не выполнен: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
