import assert from 'node:assert/strict'
import test from 'node:test'
import {ImageCache} from '../src/image-cache.ts'

const kind = {mime: 'image/png', ext: 'png'}
const result = (text) => ({blob: new Blob([text], {type: kind.mime}), kind})
const images = (ids) => new Map(ids.map((id) => [id, result(String(id))]))
const readURL = async (url) => (await fetch(url)).text()

test('shares pending and completed reads and releases only unretained URLs', async () => {
  const batches = []
  const cache = new ImageCache(async (ids) => {
    batches.push(ids)
    return images(ids)
  })
  const first = cache.get(1)
  assert.equal(cache.get(1), first)
  const [one, two] = await Promise.all([first, cache.get(2)])
  try {
    assert.deepEqual(batches, [[1, 2]])
    assert.equal(cache.peek(1), one)
    cache.retain(new Set([2]))
    assert.equal(cache.peek(1), undefined)
    await assert.rejects(readURL(one.url))
    assert.equal(await readURL(two.url), '2')
    assert.equal(cache.peek(2), two)
  } finally {
    cache.retain(new Set())
  }
  await assert.rejects(readURL(two.url))
})

test('drops detached requests from the pending batch', async () => {
  const batches = []
  const cache = new ImageCache(async (ids) => {
    batches.push(ids)
    return images(ids)
  })
  const removed = cache.get(1)
  cache.retain(new Set())
  try {
    assert.ok('error' in await removed)
    assert.equal(await readURL((await cache.get(2)).url), '2')
    assert.deepEqual(batches, [[2]])
  } finally {
    cache.retain(new Set())
  }
})

test('a late read cannot replace a newly requested image with the same ID', async () => {
  const started = Promise.withResolvers()
  const original = Promise.withResolvers()
  let attempts = 0
  const cache = new ImageCache(async () => {
    if (++attempts === 1) {
      started.resolve()
      return original.promise
    }
    return new Map([[1, result('current')]])
  })
  const old = cache.get(1)
  await started.promise
  cache.retain(new Set())
  const current = cache.get(1)
  try {
    assert.ok('error' in await old)
    assert.equal(cache.peek(1), undefined)
    original.resolve(new Map([[1, result('previous')]]))
    assert.equal(await readURL((await current).url), 'current')
    assert.equal(cache.peek(1), await current)
    assert.equal(attempts, 2)
  } finally {
    original.resolve(new Map())
    cache.retain(new Set())
  }
})

test('dispatches bounded batches and completes one read at a time', async () => {
  const first = Promise.withResolvers()
  const started = Promise.withResolvers()
  const batches = []
  const cache = new ImageCache(async (ids) => {
    batches.push(ids)
    if (batches.length === 1) {
      started.resolve()
      await first.promise
    }
    return images(ids)
  })
  const pending = Array.from({length: 55}, (_, index) => cache.get(index + 1))
  await started.promise
  try {
    assert.deepEqual(batches.map((batch) => batch.length), [24])
    first.resolve()
    assert.equal((await Promise.all(pending)).filter((item) => 'url' in item).length, 55)
    assert.deepEqual(batches.map((batch) => batch.length), [24, 24, 7])
  } finally {
    first.resolve()
    cache.retain(new Set())
  }
})

test('failed and absent reads can be retried', async () => {
  let attempts = 0
  const cache = new ImageCache(async (ids) => {
    attempts++
    if (attempts === 1) throw new Error('Read failed')
    if (attempts === 2) return new Map()
    return images(ids)
  })
  try {
    assert.ok('error' in await cache.get(1))
    assert.ok('error' in await cache.get(1))
    assert.equal(cache.peek(1), undefined)
    assert.equal(await readURL((await cache.get(1)).url), '1')
    assert.equal(attempts, 3)
  } finally {
    cache.retain(new Set())
  }
})
