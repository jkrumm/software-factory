import type { ProjectSetupField, ProjectSetupModel } from '@software-factory/contract'
import { ChatCircleIcon, CopyIcon } from '@phosphor-icons/react'
import { notify } from 'basalt-ui'
import { FormField } from 'basalt-ui/controls'
import { Section } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { Card } from 'basalt-ui/ui/card'
import { Input } from 'basalt-ui/ui/input'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Select } from 'basalt-ui/ui/select'
import { Switch } from 'basalt-ui/ui/switch'
import { Textarea } from 'basalt-ui/ui/textarea'
import { type FormEvent, type KeyboardEvent, type ReactNode, useState } from 'react'
import { Fold } from '@/components/kit'
import { PlanKeys } from '@/components/project/setup'
import { useSayInChat } from '@/components/talk/say-in-chat'
import {
  changeSentence,
  changesOf,
  type Draft,
  footWords,
  HOW_IT_SHIPS,
  splitSettings,
  valueWords,
  withEdit,
} from '@/lib/setup'

/** One key as a row: its name, the control its kind asks for, and the few words beside it. */
function Setting({
  field,
  label,
  hint,
  unset,
  value,
  disabled,
  onChange,
  onKeyDown,
}: {
  field: ProjectSetupField
  label: string
  hint: string
  /** what an unset yes/no key means; "Not set" otherwise */
  unset?: string | undefined
  value: string
  disabled: boolean
  onChange: (value: string) => void
  /** Cmd Enter sends from a field that has its own Enter */
  onKeyDown: (event: KeyboardEvent) => void
}) {
  const changed = value !== field.value
  // the row draws its own dot while the value differs from the file's
  const shared = {
    label,
    layout: 'row' as const,
    disabled,
    description: changed ? `was ${valueWords(field, field.value)}` : hint,
    className: 'border-b py-3 last:border-b-0',
  }
  if (field.kind === 'yes_no' && field.value !== '') {
    return (
      <FormField
        {...shared}
        control={{ useValue: () => [value === 'true', (next: boolean) => onChange(String(next))], isDefault: !changed }}
      >
        {(bind) => <Switch {...bind} />}
      </FormField>
    )
  }
  const control = { useValue: () => [value, onChange] as const, isDefault: !changed }
  if (field.kind === 'choice' || field.kind === 'yes_no') {
    const choices =
      field.kind === 'choice'
        ? field.choices
        : [
            { value: 'true', label: 'Yes' },
            { value: 'false', label: 'No' },
          ]
    const options = [...(field.value === '' ? [{ value: '', label: unset ?? 'Not set' }] : []), ...choices]
    return (
      <FormField {...shared} control={control}>
        {(bind) => (
          <Select
            aria-label={label}
            options={options}
            value={bind.value}
            disabled={disabled}
            onValueChange={(next) => onChange(next ?? '')}
            className="w-full"
          />
        )}
      </FormField>
    )
  }
  return (
    <FormField {...shared} control={control}>
      {(bind) =>
        field.kind === 'list' && (field.value.includes('\n') || value.includes('\n')) ? (
          <Textarea {...bind} size="sm" rows={Math.min(8, value.split('\n').length)} onKeyDown={onKeyDown} />
        ) : (
          <Input {...bind} placeholder="Not set" end={field.unit ?? undefined} onKeyDown={onKeyDown} />
        )
      }
    </FormField>
  )
}

/**
 * A repo's `project.yaml` as one form: the settings that matter open, every other folded, the file itself one fold away.
 * Nothing here writes the file: the changes go to the product's chat as a sentence, and an agent lands them.
 */
export function SetupForm({
  model,
  repo,
  work,
  chat,
  aside,
}: {
  /** the health column: it stands beside the fields, and the foot bar spans both */
  aside: ReactNode
  model: ProjectSetupModel
  repo: string
  work: boolean
  /** the slug of the product whose chat takes the sentence; null: no chat to say it in */
  chat: string | null
}) {
  const [draft, setDraft] = useState<Draft>({})
  const say = useSayInChat()
  const { open, rest } = splitSettings(model.fields, work)
  const changes = changesOf(model.fields, draft)
  const foot = changes.length > 0 ? footWords(changes.length, repo) : null
  const sentence = changeSentence(repo, changes)

  const send = () => {
    if (changes.length === 0) return
    if (chat) {
      say.run({ to: { product: chat }, text: sentence, about: `Setup of ${repo}` }, () => setDraft({}))
    } else {
      void navigator.clipboard.writeText(sentence).then(() => notify('success', { message: 'Change copied' }))
    }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    send()
  }
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      send()
    }
  }
  const setting = (field: ProjectSetupField, label: string, hint: string, unset?: string) => (
    <Setting
      key={field.path}
      field={field}
      label={label}
      hint={hint}
      unset={unset}
      value={draft[field.path] ?? field.value}
      disabled={work}
      onChange={(value) => setDraft((now) => withEdit(now, field, value))}
      onKeyDown={keys}
    />
  )
  return (
    <form aria-label={`Setup of ${repo}`} onSubmit={submit} className="grid min-w-0 gap-4">
      <div className="grid min-w-0 items-start gap-8 @wide:grid-cols-3">
        <div className="grid min-w-0 gap-8 @wide:col-span-2">
          {model.projectError ? (
            <Alert tone="bad">
              The project.yaml on the default branch does not parse; this is the last valid one. {model.projectError}
            </Alert>
          ) : null}
          {model.source === 'file' ? null : (
            <p className="text-sm text-muted-foreground">
              {model.source === 'local'
                ? 'Read from a host-local file: the repo has no project.yaml of its own.'
                : 'No project.yaml of its own: every setting is its default.'}
            </p>
          )}
          {work ? (
            <p className="text-sm text-muted-foreground">
              A chat cannot change this repo's setup. This is a work repo, so change project.yaml in your own session.
            </p>
          ) : null}
          {open.map((group) => (
            <Section key={group.title} title={group.title}>
              <div className="min-w-0">
                {group.title === HOW_IT_SHIPS && model.shipping ? (
                  <ul aria-label="The way it ships" className="grid gap-1 border-b pb-3 text-sm">
                    <li>{model.shipping.tests.sentence}</li>
                    <li>{model.shipping.releases.sentence}</li>
                  </ul>
                ) : null}
                {group.settings.map(({ field, label, hint, unset }) => setting(field, label, hint, unset))}
              </div>
            </Section>
          ))}
          <div className="min-w-0">
            {rest.length > 0 ? (
              <Fold title={`${rest.length} more settings`} quiet>
                <div className="min-w-0">{rest.map((field) => setting(field, field.label, field.description))}</div>
              </Fold>
            ) : null}
            <Fold title="The file itself" summary="project.yaml" quiet>
              <ScrollArea orientation="horizontal" aria-label="project.yaml, defaults filled in">
                <pre className="p-4 font-mono text-xs">{model.yaml}</pre>
              </ScrollArea>
            </Fold>
            <PlanKeys name={repo} />
          </div>
        </div>
        {aside}
      </div>
      {foot ? (
        <div className="sticky bottom-20 z-sticky @regular:bottom-4">
          <Card fill={false}>
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <output className="min-w-0 flex-1 basis-60 text-sm">{foot.line}</output>
              <Button type="button" variant="ghost" onClick={() => setDraft({})}>
                {changes.length === 2 ? 'Undo both' : changes.length === 1 ? 'Undo' : 'Undo all'}
              </Button>
              <Button type="submit" variant="primary" disabled={say.busy}>
                {chat ? <ChatCircleIcon /> : <CopyIcon />}
                {chat ? foot.act : 'Copy the change'}
              </Button>
            </div>
          </Card>
        </div>
      ) : null}
    </form>
  )
}
