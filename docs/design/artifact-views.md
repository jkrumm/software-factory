# Artifact views

The spec behind the artifact format **view**: a page whose every number is read from the factory when it is opened, so no
figure is typed by a model. This row defines the spec and checks it offline; resolving its bindings is `wv-view-resolver` (the section "Opening a view"),
drawing it is `wv-view-render`.

## Why

A question asked once ("why did this product slow down this week", "how much of last week's dollars went to product work")
is answered today by a session that writes an HTML Report with figures a model typed. A one-shot generated dashboard
misstates its objective in up to 77.5 % of cases in the 2026 studies; a declarative spec that is checked and repaired
raised correctness from 52 % to 80 %. A view is that spec: a closed catalogue of blocks, and a closed list of reads.

## The spec

A view is a JSON object: `version` (1), `title` and `blocks`, at most 40. The Reading place stores it as an artifact of
the format `view` beside markdown and html; only a Report is a view, because a Concept or Spec is read and judged as text.
The format column is text since migration 1099, so no migration is needed.

| Block | Shows | Binds |
|-|-|-|
| Headline | one sentence that cites figures | a template, each `{name}` a figure |
| StatRow | up to eight labelled figures | one figure each |
| BarList | a ranked list | a list, plus the row paths `label` and `value` |
| Lines | up to six series over time | a list per series, plus `x` and `y` |
| Heatmap | a grid | a list, plus `x`, `y` and `value` |
| DataTable | rows and up to twelve columns | a list, plus a path per column |
| ChainView | the dependency chain | the whole answer of `read.chain` |
| Text | prose; may cite figures like a Headline | a template |

A binding is `read`, `args` and `path`. `read` is an operation id from the list below, `args` are the arguments the read
takes (a path parameter such as a plan's name, or a query value), and `path` is a dotted path into the answer; an empty path is
the answer itself. A list block binds a path that ends at a list and names fields inside one row. A sentence that cites a
figure is a template: `{share}` is the figure bound under that name, and `{{` and `}}` are literal braces.

## The reads

The list is `VIEW_READS` in `packages/contract/src/view-spec.ts`: the factory's read verbs whose answer is a model of
figures, each with the path parameters it takes, its query schema and its answer schema. `apps/cli/test/artifact-check.test.ts`
holds it equal to the generated CLI table, so a read that is renamed or loses an argument fails the build. A question no
read answers files the missing read; the check never lets a spec guess.

## The check

One function, `checkView`, run in two places: `factory artifact check <file>` offline (a file or `-` for stdin, exit 2
with every problem and its path, as `plan check` does) and the server's artifact submission before it stores a view. It checks

- the shape: the catalogue is closed and a block takes no key it does not name;
- each binding: the read is on the list (otherwise the nearest read is named), each argument is one the read takes and parses
  against that read's own query schema, and the path exists in the read's answer and ends where the block needs it, a figure
  or a list;
- each template: every `{name}` has a binding and every binding is used.

One block's wrong shape does not hide the problems of another.

## Opening a view

`GET /v1/artifacts/<id>/view` (`factory read artifact-view <id>`) answers the latest revision with its figures filled in (`ResolvedView`
in `view-spec.ts`). Each binding is read in-process through the handler of its read with the caller's own token, so the policy and the
read token's redaction are those of the read itself; the path is then taken from the answer. Every binding reports `ok`, `no_such_path`
or `read_failed`. A block with a binding that is not `ok` is `degraded`: it carries a plain table of what resolved and none of its own
fields, so a failed read shows as a gap and never as a number. The other blocks are unaffected. A list block leaves out a row whose value
is no number. The same artifact revision and caller share one reading for 60 seconds.

## Decided


- A closed catalogue and a closed list of reads: its limit is a feature (plan E5).
- A view takes any session with the CLI as its writer for now; an `agw` workflow for it is a later row of the agw track.
- The reading is cached for 60 seconds per artifact revision and caller: this plan's. Redaction follows the caller, as every read does.
- Until `wv-view-render` lands, the Console shows a view as its JSON.
