import type { FastifyReply, FastifyRequest } from 'fastify'
import { CORRELATION_ID_HEADER, REQUEST_ID_HEADER } from '@blog/http-kit'
import { filterResponseHeaders } from '../proxy/index.ts'
import type { ProxyService } from '../proxy/index.ts'
import { firstHeader } from '../../shared/first-header.ts'
import { MEDIA_FILES_PREFIX } from './media-files.routes.ts'

const ENTRY = { prefix: '/files', service: 'media', timeout_ms: 30_000 } as const

export class MediaFilesController {
  constructor(private readonly files: Pick<ProxyService, 'forward'>) {}

  async serve(request: FastifyRequest, reply: FastifyReply) {
    // Путь без query и без раскодирования: media-service сам проверяет ключ.
    const path = new URL(request.raw.url ?? request.url, 'http://gateway').pathname
    const key = path.slice(MEDIA_FILES_PREFIX.length)
    const if_none_match = firstHeader(request.headers['if-none-match'])
    const result = await this.files.forward({
      entry: ENTRY,
      method: request.method,
      url: `/files/${key}`,
      headers: {
        [REQUEST_ID_HEADER]: request.request_id,
        [CORRELATION_ID_HEADER]: request.correlation_id,
        ...(if_none_match ? { 'if-none-match': if_none_match } : {}),
      },
      body: undefined,
      content_length: undefined,
    })
    return reply.code(result.status).headers(filterResponseHeaders(result.headers)).send(result.body)
  }
}
