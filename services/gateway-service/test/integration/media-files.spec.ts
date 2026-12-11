import Fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { errorHandler, requestContext } from '@blog/http-kit'
import { createLogger } from '@blog/logger'
import { MediaFilesController, mediaFilesRoutes } from '../../src/modules/media-files/index.ts'
import { ProxyService } from '../../src/modules/proxy/index.ts'

describe('public media files', () => {
  let app: FastifyInstance, media: FastifyInstance, proxy: ProxyService
  const seen: { url: string; if_none_match?: string; cookie?: string }[] = []

  beforeAll(async () => {
    media = Fastify()
    media.get('/files/*', async (request, reply) => {
      seen.push({
        url: request.url,
        if_none_match: request.headers['if-none-match'],
        cookie: request.headers.cookie,
      })
      if (request.url !== '/files/uploads/one') return reply.code(404).send({ code: 'not_found' })
      reply
        .header('ETag', '"v1"')
        .header('Cache-Control', 'public, max-age=31536000, immutable')
        .header('Cross-Origin-Resource-Policy', 'cross-origin')
        .header('Set-Cookie', 'leak=1')
      if (request.headers['if-none-match'] === '"v1"') return reply.code(304).send()
      return reply.type('image/png').send(Buffer.from('png'))
    })
    const origin = await media.listen({ host: '127.0.0.1', port: 0 })
    proxy = new ProxyService({
      content: origin,
      media: origin,
      identity: origin,
      discussion: origin,
      messaging: origin,
      notification: origin,
    })
    app = Fastify()
    await app.register(requestContext, { logger: createLogger({ service: 'media-files-test', level: 'silent' }) })
    await app.register(errorHandler)
    await app.register(mediaFilesRoutes, { controller: new MediaFilesController(proxy) })
  })

  afterAll(async () => {
    await app.close()
    await proxy.close()
    await media.close()
  })

  it('streams the file from media-service with its caching headers and without cookies', async () => {
    const response = await app.inject({ url: '/media/uploads/one?v=2', headers: { cookie: 'blog_session=secret' } })
    expect(response.statusCode).toBe(200)
    expect(response.body).toBe('png')
    expect(response.headers).toMatchObject({
      'content-type': 'image/png',
      etag: '"v1"',
      'cache-control': 'public, max-age=31536000, immutable',
      'cross-origin-resource-policy': 'cross-origin',
    })
    expect(response.headers['set-cookie']).toBeUndefined()
    expect(seen.at(-1)).toEqual({ url: '/files/uploads/one', if_none_match: undefined, cookie: undefined })
  })

  it('passes conditional requests and missing files through', async () => {
    const cached = await app.inject({ url: '/media/uploads/one', headers: { 'if-none-match': '"v1"' } })
    expect(cached.statusCode).toBe(304)
    expect((await app.inject({ method: 'HEAD', url: '/media/uploads/one' })).statusCode).toBe(200)
    expect((await app.inject('/media/uploads/two')).statusCode).toBe(404)
    expect((await app.inject({ method: 'POST', url: '/media/uploads/one' })).statusCode).toBe(404)
  })
})
