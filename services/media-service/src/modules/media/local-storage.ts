import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Readable } from 'node:stream'
import type { ObjectStore, OpenedObject } from './media.types.ts'

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const MAX_KEY_LENGTH = 512

/** Ключ объекта — относительный путь из безопасных сегментов: без `..`, скрытых файлов и абсолютных путей. */
export function isStorageKey(key: string): boolean {
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) return false
  return key.split('/').every((segment) => SEGMENT.test(segment) && !segment.includes('..'))
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

/** Хранилище на диске сервера: ключ `uploads/<id>` — файл `<root>/uploads/<id>`. */
export class LocalStorage implements ObjectStore {
  private readonly root: string

  constructor(root: string) {
    this.root = resolve(root)
  }

  private path(key: string): string {
    if (!isStorageKey(key)) throw new Error('Недопустимый ключ объекта')
    const path = resolve(this.root, key)
    if (!path.startsWith(this.root + sep)) throw new Error('Недопустимый ключ объекта')
    return path
  }

  /** Создаёт корневой каталог и проверяет, что в него можно писать. */
  async init(): Promise<void> {
    await mkdir(this.root, { recursive: true })
    await this.check()
  }

  close(): void {}

  async check(): Promise<void> {
    const key = `connection-tests/${randomUUID()}`
    const body = Buffer.from('storage connection test')
    await this.put({ key, body, content_type: 'text/plain' })
    try {
      const stored = await this.get({ key, max_bytes: 1024 })
      if (!stored || !body.equals(stored)) throw new Error('Storage read verification failed')
    } finally {
      await rm(this.path(key), { force: true })
    }
  }

  async exists(key: string): Promise<boolean> {
    try {
      return (await stat(this.path(key))).isFile()
    } catch (error) {
      if (isMissing(error)) return false
      throw error
    }
  }

  /** Запись через временный файл и `rename`: читатель не увидит недописанный объект. */
  async put({ key, body }: { key: string; body: Uint8Array; content_type: string }): Promise<void> {
    const path = this.path(key)
    await mkdir(dirname(path), { recursive: true })
    const temporary = `${path}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, body, { flag: 'wx' })
      await rename(temporary, path)
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
  }

  async get({ key, max_bytes }: { key: string; max_bytes: number }): Promise<Uint8Array | null> {
    try {
      const path = this.path(key)
      const info = await stat(path)
      if (!info.isFile() || info.size > max_bytes) return null
      return await readFile(path)
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
  }

  async stream(key: string): Promise<Readable | null> {
    return (await this.open(key))?.body ?? null
  }

  /** Поток и размер файла; дескриптор открыт заранее, поэтому размер и содержимое совпадают. */
  async open(key: string): Promise<OpenedObject | null> {
    let handle
    try {
      handle = await open(this.path(key), 'r')
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
    try {
      const info = await handle.stat()
      if (!info.isFile()) {
        await handle.close()
        return null
      }
      return { body: handle.createReadStream(), size: info.size, modified_at: info.mtime }
    } catch (error) {
      await handle.close()
      throw error
    }
  }
}
