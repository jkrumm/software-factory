import { describe, expect, test } from 'bun:test'
import { srcHash } from '@software-factory/contract'
import { renderToStaticMarkup } from 'react-dom/server'
import { ArtifactContent } from '../src/components/artifact-content.tsx'

const html = (source: string, imageHosts: readonly string[] = ['images.example.com']) =>
  renderToStaticMarkup(
    <ArtifactContent
      format="markdown"
      content={source}
      imageHosts={imageHosts}
      primary={false}
      quotes={[]}
      focus={null}
      images={[]}
      onSelect={() => {}}
      onOpen={() => {}}
      onHeadings={() => {}}
      onSection={() => {}}
      jump={null}
      cleared={0}
      reading="default"
    />,
  )

describe('pictures in a Markdown artifact', () => {
  // no referrer is the page's header, held by apps/server/test/console.test.ts
  test('a picture of a listed host loads', () => {
    const out = html('![shot](https://images.example.com/a.png)')
    expect(out).toContain('src="https://images.example.com/a.png"')
  })

  test('a *.domain entry covers its subdomains and not the bare domain, as the page CSP does', () => {
    const hosts = ['*.cdn.example.com']
    expect(html('![shot](https://a.cdn.example.com/a.png)', hosts)).toContain('<img')
    expect(html('![shot](https://cdn.example.com/a.png)', hosts)).not.toContain('<img')
  })

  test('any other picture is words, and keeps the name its comments find it by', () => {
    for (const url of ['https://other.example.org/b.png', 'http://images.example.com/c.png', '/d.png']) {
      const out = html(`![shot](${url})`)
      expect(out).not.toContain('<img')
      expect(out).toContain('[picture not shown: shot]')
      expect(out).toContain(`data-hash="${srcHash(url)}"`)
    }
  })
})
