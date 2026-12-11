import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { MediaKind, MediaUploadResponse } from '@blog/contracts'
import { ForbiddenError, NotFoundError, RestrictedError, UnauthorizedError, ValidationError } from '@blog/errors'
import { validateFavicon } from './favicon-validation.ts'
import { compressImage } from './image-compression.ts'
import { isStorageKey } from './local-storage.ts'
import { PayloadTooLargeError, UnsupportedMediaError } from './media.errors.ts'
import { MEDIA_LIMITS, TEXT_MIME, readBounded, sniff } from './media.sniff.ts'
import type { MediaRepositoryPort, MediaRuntime, ObjectStore, OpenedObject, UploadInput } from './media.types.ts'

const MANIFEST_LIMIT_BYTES = 128 * 1024
const UPLOAD_KEY = /^uploads\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
/** Файлы без записи в `files` (обложки для соцсетей, seed): тип — по расширению. */
const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
}
const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico',
  'application/pdf': 'pdf',
  'application/rtf': 'rtf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/manifest+json': 'webmanifest',
  [TEXT_MIME]: 'txt',
}
const INLINE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon'])

export type PublicFile = OpenedObject & { mime: string; disposition: string }

function publicUrl(base: string, key: string): string {
  return `${base.replace(/\/$/, '')}/${key}`
}

export class MediaService {
  constructor(
    private readonly repository: MediaRepositoryPort,
    private readonly store: ObjectStore,
    private readonly public_base: string,
    private readonly runtime?: MediaRuntime,
  ) {}

  async upload(input: UploadInput): Promise<MediaUploadResponse> {
    const { viewer } = input
    if (!viewer.user_id) throw new UnauthorizedError()
    if (viewer.is_restricted) throw new RestrictedError()
    if (!input.idempotency_key)
      throw new ValidationError({
        message: 'Нужен заголовок X-Idempotency-Key',
        details: { field: 'idempotency_key' },
      })

    const existing = await this.repository.findByKey(viewer.user_id, input.idempotency_key)
    if (existing) return existing

    if (input.kind === 'favicon' && viewer.role !== 'superadmin')
      throw new ForbiddenError({ message: 'Загрузка favicon доступна суперадминистратору' })
    const limit = input.variant === 'manifest' ? MANIFEST_LIMIT_BYTES : MEDIA_LIMITS[input.kind]
    if (input.content_length !== undefined && input.content_length > limit) throw new PayloadTooLargeError(limit)

    let bytes = await readBounded(input.body as Readable, limit)
    let mime =
      input.kind === 'favicon' && input.variant ? await validateFavicon(bytes, input.variant) : await sniff(bytes, input.kind)
    if (!mime) throw new UnsupportedMediaError(null)

    const target = await this.runtime?.current()
    if (input.kind === 'image' && target) ({ bytes, mime } = await compressImage(bytes, mime, target.compression))

    const id = randomUUID()
    const key = `uploads/${id}`
    const url = publicUrl(target?.public_url ?? this.public_base, key)
    await (target?.store ?? this.store).put({
      key,
      body: bytes,
      content_type: mime === TEXT_MIME ? `${TEXT_MIME}; charset=utf-8` : mime,
    })
    const stored = await this.repository.insert({
      id,
      uploader_id: viewer.user_id,
      kind: input.kind,
      mime,
      byte_size: bytes.length,
      url,
      idempotency_key: input.idempotency_key,
      storage_id: target?.storage_id ?? null,
    })
    if (stored) return stored
    const raced = await this.repository.findByKey(viewer.user_id, input.idempotency_key)
    if (!raced) throw new Error('файл не сохранился')
    return raced
  }

  async content(url: string): Promise<{ body: Readable; mime: string }> {
    const file = await this.repository.findByUrl(url)
    if (!file || file.kind !== 'favicon' || !file.id || !file.mime) throw new NotFoundError()
    const key = `uploads/${file.id}`
    const store = this.runtime ? (await this.runtime.forStorage(file.storage_id ?? null)).store : this.store
    const bytes = !store.stream && store.get ? await store.get({ key, max_bytes: MEDIA_LIMITS.favicon }) : null
    const body = store.stream ? await store.stream(key) : bytes ? Readable.from([bytes]) : null
    if (!body) throw new NotFoundError()
    return { body, mime: file.mime }
  }

  /**
   * Файл из хранилища на диске сервера для публичной отдачи. Файлы из S3 (R2) браузер берёт по их
   * собственному адресу, поэтому здесь ищется только то, что лежит в хранилище по умолчанию.
   */
  async file(key: string): Promise<PublicFile> {
    if (!isStorageKey(key) || !this.store.open) throw new NotFoundError()
    const upload = UPLOAD_KEY.exec(key)
    let mime: string | undefined
    let kind: MediaKind | null = null
    if (upload?.[1]) {
      const found = await this.repository.findById?.(upload[1])
      if (!found?.mime || found.storage_id) throw new NotFoundError()
      mime = found.mime
      kind = found.kind
    } else {
      mime = MIME_BY_EXTENSION[key.slice(key.lastIndexOf('.') + 1).toLowerCase()]
    }
    if (!mime) throw new NotFoundError()
    const opened = await this.store.open(key)
    if (!opened) throw new NotFoundError()
    const is_inline = kind !== 'attachment' && INLINE_MIME.has(mime)
    const name = `${key.slice(key.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '')}.${EXTENSION_BY_MIME[mime] ?? 'bin'}`
    return {
      ...opened,
      mime: mime === TEXT_MIME ? `${TEXT_MIME}; charset=utf-8` : mime,
      disposition: is_inline ? 'inline' : `attachment; filename="${name}"`,
    }
  }

  async lookup(url: string): Promise<{ uploader_id: string; kind: MediaKind; public_url?: string }> {
    const file = await this.repository.findByUrl(url)
    if (!file) throw new NotFoundError({ message: 'Файл не найден' })
    const target = await this.runtime?.forStorage(file.storage_id ?? null)
    return { uploader_id: file.uploader_id, kind: file.kind, ...(target ? { public_url: target.public_url } : {}) }
  }
}
