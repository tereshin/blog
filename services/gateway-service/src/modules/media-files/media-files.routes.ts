import type { FastifyPluginAsync } from 'fastify'
import type { MediaFilesController } from './media-files.controller.ts'

export type MediaFilesRoutesOptions = { controller: MediaFilesController }

/** Публичный путь файлов с диска сервера: `S3_PUBLIC_URL` указывает сюда, например `https://example.com/media`. */
export const MEDIA_FILES_PREFIX = '/media/'

/**
 * `GET|HEAD /media/*` → `media-service /files/*`. Без сессии, CSRF, режима обслуживания и лимита запросов:
 * это публичные неизменяемые файлы, как раньше у объектного хранилища.
 */
export const mediaFilesRoutes: FastifyPluginAsync<MediaFilesRoutesOptions> = async (app, { controller }) => {
  app.get(`${MEDIA_FILES_PREFIX}*`, { config: { is_public: true } }, (request, reply) => controller.serve(request, reply))
}
