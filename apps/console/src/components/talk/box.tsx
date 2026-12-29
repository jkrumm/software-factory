import type { ThreadAbout } from '@software-factory/contract'
import { ImageIcon } from '@phosphor-icons/react'
import { useControl } from 'basalt-ui'
import { Composer } from 'basalt-ui/ai'
import { useRef, type ClipboardEvent, type ComponentProps, type DragEvent, type ReactNode } from 'react'
import { aboutStore } from '@/lib/about'
import type { Box } from '@/lib/talk'
import { AboutChips } from './ask-about.tsx'
import { PictureStrip } from './picture-strip.tsx'
import { usePictures } from './pictures.ts'

const hasFiles = (event: DragEvent): boolean => event.dataTransfer.types.includes('Files')

/**
 * The box a message is written in, its pictures over it: pasted, dropped, or chosen from the add menu (on a phone, the
 * system's picker). `onSend` gets the words and the pictures the factory holds; while one is still on its way, Send
 * keeps the words in the box.
 */
export function WritingBox({
  box,
  onSend,
  heldBy,
  ...composer
}: {
  /** "For", at the foot */
  choices?: ReactNode
  model?: ComponentProps<typeof Composer>['model']
  /** rests on one line until it is used */
  collapse?: boolean
  /** what the chat stands still for, one line over the box */
  heldBy?: string | undefined
  box: Box
  /** `plan`: the one the message is about, where the Composer's chip named it */
  onSend: (text: string, files: string[], about: ThreadAbout[], plan?: string) => void
  about?: ComponentProps<typeof Composer>['about']
  'aria-label': string
  placeholder: string
  defaultValue: string
  tall?: boolean
  onDraftChange: (text: string) => void
}) {
  const { pictures, preparing, notice, say, add, remove, again, check, clear } = usePictures(box)
  const [about] = useControl(aboutStore(box))
  const picker = useRef<HTMLInputElement>(null)
  const onPaste = (event: ClipboardEvent) => {
    const { files } = event.clipboardData
    // a copy that carries words too is a paste of words
    if (files.length === 0 || event.clipboardData.getData('text/plain') !== '') return
    event.preventDefault()
    void add(Array.from(files))
  }
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      onPaste={onPaste}
      onDragOver={(event) => hasFiles(event) && event.preventDefault()}
      onDrop={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        void add(Array.from(event.dataTransfer.files))
      }}
    >
      <AboutChips
        about={about}
        onRemove={(index) => aboutStore(box).set((now) => now.filter((_, at) => at !== index))}
      />
      <PictureStrip pictures={pictures} onRemove={remove} onAgain={again} onImageError={check} />
      {notice ? <output className="block text-sm text-muted-foreground">{notice}</output> : null}
      <input
        ref={picker}
        type="file"
        accept="image/*"
        multiple
        hidden
        data-testid="talk-picker"
        onChange={(event) => {
          void add(Array.from(event.currentTarget.files ?? []))
          // the same file chosen again is a choice
          event.currentTarget.value = ''
        }}
      />
      <Composer
        {...composer}
        {...(heldBy === undefined ? {} : { waiting: { label: heldBy } })}
        // Send needs words: with a picture there the box asks for them
        placeholder={pictures.length > 0 ? 'Add words to send' : composer.placeholder}
        add={[{ id: 'picture', label: 'Add picture', icon: ImageIcon, onSelect: () => picker.current?.click() }]}
        onSend={(message) => {
          const files = pictures.flatMap((one) => (one.sha ? [one.sha] : []))
          if (preparing || files.length < pictures.length) {
            say(
              pictures.some((one) => one.why)
                ? 'A picture failed. Try again or remove it.'
                : "Still uploading. Press Send again once it's there.",
            )
            // the composer gives the words back
            throw new Error('the pictures are not all there')
          }
          onSend(message.text, files, aboutStore(box).get(), message.about[0]?.id)
          clear()
          aboutStore(box).set([])
        }}
      />
    </div>
  )
}
