import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { resolveImage, srcHash } from '@software-factory/contract'
import { filePictureCopies } from '../../src/adapters/blobs/picture-copies.ts'
import { inlinedHtml, keepPictures, picturesOf } from '../../src/app/picture-copies.ts'
import { imageRefs } from '../../src/domains/checkpoints/artifact.ts'
import { linkedPictures, unloadedPictures } from '../../src/domains/checkpoints/pictures.ts'

const HOSTS = ['images.example.com']
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 1])

let dir: string
beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-pictures-')
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const answering = (status: number, body: Uint8Array = JPEG) => {
  const asked: string[] = []
  const copies = filePictureCopies(`${dir}/${Bun.randomUUIDv7()}`, HOSTS, async (url) => {
    asked.push(url)
    return new Response(Uint8Array.from(body), { status })
  })
  return { copies, asked }
}

describe('linked pictures', () => {
  test('are the listed hosts’ Markdown images and img sources, as a browser reads the address', () => {
    const content = [
      '![a](https://images.example.com/a.png)',
      '<img alt="b" src="https://images.example.com/b.png?x=1&amp;y=2">',
      '![r][ref]\n\n[ref]: https://images.example.com/r.png',
      '![c](https://other.example.org/c.png) ![d](http://images.example.com/d.png) <img src="data:image/png;base64,AA">',
    ].join('\n')
    expect(linkedPictures(content, HOSTS)).toEqual([
      'https://images.example.com/a.png',
      'https://images.example.com/r.png',
      'https://images.example.com/b.png?x=1&y=2',
    ])
  })

  test('an HTML artifact is served with the copy inlined, its comment anchor kept, and a line where there is none', async () => {
    const src = 'https://images.example.com/held.jpg?x=1&y=2'
    const html = `<img alt="held" src="https://images.example.com/held.jpg?x=1&amp;y=2"><img alt="gone" src="https://images.example.com/gone.jpg">`
    const copies = filePictureCopies(`${dir}/html`, HOSTS, async (url) =>
      url === src ? new Response(JPEG) : new Response('gone', { status: 404 }),
    )
    expect(await keepPictures(copies, html)).toEqual(new Set([src]))
    const served = await inlinedHtml(copies, html)
    expect(served).toContain(`src="data:image/jpeg;base64,${Buffer.from(JPEG).toString('base64')}"`)
    expect(served).toContain(`data-src-hash="${srcHash(src)}"`)
    expect(served).toContain('data:image/svg+xml,')
    expect(served).toContain('could%20not%20be%20had')
    expect(served).not.toContain('https://images.example.com')
    // the comment is stored against the written address, and the stored document still resolves it
    const commented = { occurrence: 0, srcHash: srcHash(src), label: 'held', x: null, y: null }
    expect(resolveImage(imageRefs(html, 'html'), commented)).toBe(0)
  })

  test('a held picture is not fetched again, and one that answers no picture is not held', async () => {
    const link = 'https://images.example.com/a.jpg'
    const good = answering(200)
    await keepPictures(good.copies, `![a](${link})`)
    await keepPictures(good.copies, `![a](${link})`)
    expect(good.asked).toEqual([link])

    for (const bad of [answering(403), answering(200, new TextEncoder().encode('<html>'))]) {
      expect(await keepPictures(bad.copies, `![a](${link})`)).toEqual(new Set())
      expect(await picturesOf(bad.copies, `![a](${link})`)).toEqual([{ hash: srcHash(link), path: null }])
    }
  })

  test('a body over 10 MB is left unread past the limit and not held', async () => {
    let sent = 0
    const copies = filePictureCopies(`${dir}/big`, HOSTS, async () => {
      const chunk = new Uint8Array(1024 * 1024)
      chunk.set(JPEG)
      return new Response(
        new ReadableStream({
          pull(controller) {
            sent++
            controller.enqueue(chunk)
          },
        }),
      )
    })
    expect(await keepPictures(copies, '![a](https://images.example.com/big.jpg)')).toEqual(new Set())
    expect(sent).toBeLessThan(15)
  })

  test('a hand-over refuses no picture the factory holds', () => {
    const link = 'https://images.example.com/a.png?X-Amz-Date=20260101T000000Z&X-Amz-Expires=60'
    const now = new Date('2026-03-01T00:00:00Z')
    expect(unloadedPictures(`![a](${link})`, 'markdown', HOSTS, now)).toHaveLength(1)
    expect(unloadedPictures(`![a](${link})`, 'markdown', HOSTS, now, new Set([link]))).toEqual([])
    expect(unloadedPictures(`<img src="${link}">`, 'html', HOSTS, now)).toHaveLength(1)
    expect(unloadedPictures(`<img src="${link}">`, 'html', HOSTS, now, new Set([link]))).toEqual([])
  })
})
