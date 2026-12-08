import { cn } from 'basalt-ui/core/cn'
import type { SectionProps } from 'basalt-ui/page'
import { InfoHint as Hint } from 'basalt-ui/ui/info-hint'
import { GUIDE_URL, needsGuide } from '@/lib/guide'
import { LANGUAGE } from '@/lib/language.gen'

/** A word that `docs/language.md` defines, lower-cased; a miss is a type error. */
export type InfoWord = keyof typeof LANGUAGE

export interface InfoHintProps {
  /** The domain word, in any capitalisation ("Errand", "quarantined signal"). */
  word: InfoWord | Capitalize<InfoWord>
  className?: string
}

const GUIDE_LINK = 'Read more in the language guide'

/** The word's definition as basalt-ui's `Section` takes it in `info`, with the guide link where the definition needs it. */
export function infoOf(word: InfoWord): NonNullable<SectionProps['info']> {
  const definition = LANGUAGE[word]
  return needsGuide(definition) ? [{ text: definition, href: GUIDE_URL, label: GUIDE_LINK }] : definition
}

/** basalt-ui's ⓘ beside a domain word. Its text is the word's definition from `docs/language.md`, generated, never retyped. */
export function InfoHint({ word, className }: InfoHintProps) {
  const definition = LANGUAGE[word.toLowerCase() as InfoWord]
  const title = `${word.charAt(0).toUpperCase()}${word.slice(1)}`
  return (
    <Hint label={title} className={cn(className)}>
      {needsGuide(definition) ? (
        // spans only: the panel sits where a paragraph may
        <span className="flex flex-col items-start gap-2">
          <span>{definition}</span>
          <a
            href={GUIDE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-foreground underline underline-offset-2 focus-ring"
          >
            {GUIDE_LINK}
          </a>
        </span>
      ) : (
        definition
      )}
    </Hint>
  )
}
