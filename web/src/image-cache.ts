import type {ImageKind} from './image'

export type ImageRead = {blob: Blob; kind: ImageKind} | {error: string}
type LoadedImage = {url: string; kind: ImageKind; bytes: number}
export type Loaded = LoadedImage | {error: string}

interface Entry {
  id: number
  promise: Promise<Loaded>
  resolve: (result: Loaded) => void
  loaded?: LoadedImage
}

const RELEASED = {error: 'The image is no longer part of the current view.'}
const BATCH_SIZE = 24

export class ImageCache {
  private readonly entries = new Map<number, Entry>()
  private readonly queued = new Set<Entry>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private reading = false
  private readonly read: (ids: number[]) => Promise<Map<number, ImageRead>>

  constructor(read: (ids: number[]) => Promise<Map<number, ImageRead>>) {
    this.read = read
  }

  get(id: number): Promise<Loaded> {
    const existing = this.entries.get(id)
    if (existing) return existing.promise

    let resolve!: Entry['resolve']
    const promise = new Promise<Loaded>((done) => {resolve = done})
    const entry = {id, promise, resolve}
    this.entries.set(id, entry)
    this.queued.add(entry)
    this.schedule(25)
    return promise
  }

  peek(id: number) {
    return this.entries.get(id)?.loaded
  }

  retain(ids: ReadonlySet<number>) {
    for (const [id, entry] of this.entries) {
      if (ids.has(id)) continue
      this.entries.delete(id)
      this.queued.delete(entry)
      if (entry.loaded) URL.revokeObjectURL(entry.loaded.url)
      entry.resolve(RELEASED)
    }
    if (!this.queued.size) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  private schedule(delay: number) {
    if (this.reading || this.timer !== undefined || !this.queued.size) return
    this.timer = setTimeout(() => {void this.flush()}, delay)
  }

  private async flush() {
    this.timer = undefined
    this.reading = true
    const batch: Entry[] = []
    for (const entry of this.queued) {
      this.queued.delete(entry)
      batch.push(entry)
      if (batch.length === BATCH_SIZE) break
    }

    try {
      const results = await this.read(batch.map((entry) => entry.id))
      for (const entry of batch) {
        if (this.entries.get(entry.id) !== entry) continue
        const result = results.get(entry.id) ?? {error: 'image not found'}
        if ('error' in result) {
          this.entries.delete(entry.id)
          entry.resolve(result)
          continue
        }
        entry.loaded = {url: URL.createObjectURL(result.blob), kind: result.kind, bytes: result.blob.size}
        entry.resolve(entry.loaded)
      }
    } catch {
      for (const entry of batch) {
        if (this.entries.get(entry.id) !== entry || entry.loaded) continue
        this.entries.delete(entry.id)
        entry.resolve({error: 'The node did not return images.'})
      }
    } finally {
      this.reading = false
      this.schedule(0)
    }
  }
}
