import { LocalStorage } from '../modules/media/index.ts'
import type { SeedObjectStore } from './object-store.ts'

/** Хранилище на диске сервера: существующий объект не перезаписывается. */
export function createLocalSeedStore(root: string): SeedObjectStore {
  const storage = new LocalStorage(root)
  return {
    exists: (key) => storage.exists(key),
    put: (input) => storage.put(input),
  }
}
