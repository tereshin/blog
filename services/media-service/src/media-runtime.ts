import type { Env } from './config/env.ts'
import type { DbHandle } from './infra/db/client.ts'
import { MediaRepository, MediaStorage } from './modules/media/index.ts'
import type { ObjectStore } from './modules/media/index.ts'
import {
  MediaSettingsRepository,
  MediaSettingsService,
  SettingsCipher,
} from './modules/media-settings/index.ts'

/** Хранилище по умолчанию — `store` (диск сервера); S3 (R2) подключается из настроек администратора. */
export function createMediaRuntime(
  env: Env,
  database: DbHandle,
  store: ObjectStore & { check?: () => Promise<void> },
): MediaSettingsService {
  return new MediaSettingsService(
    new MediaSettingsRepository(database.db),
    { store, public_url: env.S3_PUBLIC_URL },
    new SettingsCipher(env.MEDIA_SETTINGS_ENCRYPTION_KEY),
    (config) => new MediaStorage(config),
    new MediaRepository(database.db),
  )
}
