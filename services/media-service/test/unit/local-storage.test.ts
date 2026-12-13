import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { errorHandler, requestContext } from '@blog/http-kit'
import { createLogger } from '@blog/logger'
import {
  LocalStorage,
  MediaController,
  MediaService,
  isStorageKey,
  mediaRoutes,
} from '../../src/modules/media/index.ts'
import type { MediaRepositoryPort } from '../../src/modules/media/index.ts'
import type { FoundFile } from '../../src/modules/media/media.types.ts'

const PUBLIC_URL = 'http://localhost:3000/media'

let directory: string
let storage: LocalStorage

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'local-storage-'))
  storage = new LocalStorage(join(directory, 'media'))
  await storage.init()
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

async function read(body: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of body) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

describe('LocalStorage', () => {
  it('writes, reads, streams and reports objects by key', async () => {
    const body = Buffer.from('hello')
    await storage.put({ key: 'uploads/one', body, content_type: 'text/plain' })
    expect(await storage.exists('uploads/one')).toBe(true)
    expect(Buffer.from((await storage.get({ key: 'uploads/one', max_bytes: 10 })) ?? [])).toEqual(body)
    expect(await storage.get({ key: 'uploads/one', max_bytes: 2 })).toBeNull()
    const opened = await storage.open('uploads/one')
    if (!opened) throw new Error('Missing stored object')
    expect(opened.size).toBe(5)
    expect(await read(opened.body)).toEqual(body)
    expect(await storage.open('uploads/missing')).toBeNull()
    expect(await storage.exists('uploads/missing')).toBe(false)
  })

  it('leaves no temporary or connection-test files behind', async () => {
    await storage.put({ key: 'uploads/one', body: Buffer.from('a'), content_type: 'text/plain' })
    await storage.check()
    expect(await readdir(join(directory, 'media', 'uploads'))).toEqual(['one'])
    expect(await readdir(join(directory, 'media', 'connection-tests'))).toEqual([])
  })

  it('rejects keys that could escape the storage directory', async () => {
    for (const key of ['../secret', 'uploads/../../secret', '/etc/passwd', 'uploads/.hidden', 'uploads//x', '', 'a\\b'])
      expect(isStorageKey(key)).toBe(false)
    expect(isStorageKey('social-covers/1/2/og.jpg')).toBe(true)
    await writeFile(join(directory, 'secret'), 'secret')
    await expect(storage.put({ key: '../secret', body: Buffer.from('x'), content_type: 'text/plain' })).rejects.toThrow()
    await expect(storage.get({ key: '../secret', max_bytes: 100 })).rejects.toThrow()
  })
})

describe('GET /files/*', () => {
  let app: FastifyInstance
  const records = new Map<string, FoundFile>()
  const repository: MediaRepositoryPort = {
    findByKey: async () => null,
    findByUrl: async () => null,
    findById: async (id) => records.get(id) ?? null,
    insert: async () => null,
  }

  beforeEach(async () => {
    records.clear()
    app = Fastify()
    await app.register(requestContext, { logger: createLogger({ service: 'test', level: 'silent' }) })
    await app.register(errorHandler)
    await app.register(mediaRoutes, {
      controller: new MediaController(new MediaService(repository, storage, PUBLIC_URL)),
    })
  })

  afterEach(async () => {
    await app.close()
  })

  async function upload(record: Omit<FoundFile, 'id'>, body: Buffer): Promise<string> {
    const id = randomUUID()
    records.set(id, { ...record, id })
    await storage.put({ key: `uploads/${id}`, body, content_type: record.mime ?? '' })
    return id
  }

  it('serves images inline with immutable caching and a sandboxing policy', async () => {
    const id = await upload({ uploader_id: randomUUID(), kind: 'image', mime: 'image/png', storage_id: null }, Buffer.from('png'))
    const response = await app.inject(`/files/uploads/${id}`)
    expect(response.statusCode).toBe(200)
    expect(response.body).toBe('png')
    expect(response.headers).toMatchObject({
      'content-type': 'image/png',
      'content-length': '3',
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'cross-origin',
      'content-disposition': 'inline',
    })
    expect(response.headers['content-security-policy']).toContain('sandbox')
    const cached = await app.inject({ url: `/files/uploads/${id}`, headers: { 'if-none-match': String(response.headers.etag) } })
    expect(cached.statusCode).toBe(304)
  })

  it('downloads attachments instead of rendering them on the site origin', async () => {
    const id = await upload({ uploader_id: randomUUID(), kind: 'attachment', mime: 'text/plain', storage_id: null }, Buffer.from('<script>'))
    const response = await app.inject(`/files/uploads/${id}`)
    expect(response.headers['content-type']).toBe('text/plain; charset=utf-8')
    expect(response.headers['content-disposition']).toBe(`attachment; filename="${id}.txt"`)
  })

  it('serves files without a record by extension and hides everything else', async () => {
    await storage.put({ key: 'social-covers/a/1/og.jpg', body: Buffer.from('jpg'), content_type: 'image/jpeg' })
    expect((await app.inject('/files/social-covers/a/1/og.jpg')).headers['content-type']).toBe('image/jpeg')
    const remote = await upload({ uploader_id: randomUUID(), kind: 'image', mime: 'image/png', storage_id: randomUUID() }, Buffer.from('png'))
    await storage.put({ key: 'connection-tests/x', body: Buffer.from('x'), content_type: 'text/plain' })
    for (const url of [
      `/files/uploads/${remote}`,
      `/files/uploads/${randomUUID()}`,
      '/files/uploads/not-a-uuid',
      '/files/connection-tests/x',
      '/files/..%2F..%2Fetc%2Fpasswd',
      '/files/social-covers/a/1/missing.jpg',
    ])
      expect((await app.inject(url)).statusCode, url).toBe(404)
  })
})
