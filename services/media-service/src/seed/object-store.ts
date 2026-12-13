export type SeedObjectStore = {
  exists: (key: string) => Promise<boolean>
  put: (input: { key: string; body: Uint8Array; content_type: string }) => Promise<void>
}
