import type { ProjectSetupField, ProjectSetupModel } from '@software-factory/contract'
import { useState } from 'react'
import { Section } from '@/components/kit'
import { Button } from 'basalt-ui/ui/button'
import { Alert } from 'basalt-ui/ui/alert'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Table as StaticTable, TableBody, TableCell, TableHead, TableRow } from 'basalt-ui/ui/table'
import { Mono } from './parts'

/** A key of the file: its full path, the schema's description, and the value in force. */
function FieldRow({ field, parent }: { field: ProjectSetupField; parent: boolean }) {
  const empty = field.value === ''
  const value = (
    <>
      {empty ? (
        !parent ? (
          <span className="text-muted-foreground">Not set</span>
        ) : null
      ) : (
        <pre className="font-mono text-xs wrap-anywhere whitespace-pre-wrap">{field.value}</pre>
      )}
      {!empty && field.isDefault ? <span className="text-xs text-muted-foreground">The default</span> : null}
    </>
  )
  return (
    <TableRow>
      <TableHead scope="row" className="whitespace-normal @regular:w-2/5">
        <div className="grid gap-1">
          <Mono>{field.path}</Mono>
          <p className="text-sm text-muted-foreground">{field.description}</p>
          <div className="text-foreground @regular:hidden">{value}</div>
        </div>
      </TableHead>
      <TableCell className="hidden whitespace-normal @regular:table-cell">{value}</TableCell>
    </TableRow>
  )
}

/** The `project.yaml` in force as a form, each key with the meaning the schema gives it, and the file itself behind a toggle. */
export function SetupForm({ model }: { model: ProjectSetupModel }) {
  const [raw, setRaw] = useState(false)
  return (
    <Section
      title="project.yaml"
      aside={
        <fieldset className="inline-flex gap-1" aria-label="View">
          <Button
            type="button"
            size="sm"
            variant={raw ? 'ghost' : 'secondary'}
            aria-pressed={!raw}
            onClick={() => setRaw(false)}
          >
            Form
          </Button>
          <Button
            type="button"
            size="sm"
            variant={raw ? 'secondary' : 'ghost'}
            aria-pressed={raw}
            onClick={() => setRaw(true)}
          >
            Raw file
          </Button>
        </fieldset>
      }
    >
      <div className="@container grid min-w-0 gap-4">
        {model.projectError ? (
          <Alert tone="bad">
            The project.yaml on the default branch does not parse; this is the last valid one. {model.projectError}
          </Alert>
        ) : null}
        {model.source === 'local' ? (
          <p className="text-sm text-muted-foreground">
            This project is read from a host-local file, not from the repo: the repo has no project.yaml of its own.
          </p>
        ) : null}
        {model.source === 'defaults' ? (
          <p className="text-sm text-muted-foreground">
            This project has no project.yaml of its own: every key is its default.
          </p>
        ) : null}
        {raw ? (
          <ScrollArea orientation="horizontal" aria-label="project.yaml, defaults filled in">
            <pre className="p-4 font-mono text-xs">{model.yaml}</pre>
          </ScrollArea>
        ) : (
          <StaticTable aria-label="project.yaml keys" className="table-fixed">
            <TableBody>
              {model.fields.map((field) => (
                <FieldRow
                  key={field.path}
                  field={field}
                  parent={model.fields.some((other) => other.path.startsWith(`${field.path}.`))}
                />
              ))}
            </TableBody>
          </StaticTable>
        )}
      </div>
    </Section>
  )
}
