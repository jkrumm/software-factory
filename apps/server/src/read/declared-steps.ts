import type { SQL } from 'bun'
import * as z from 'zod'
import { StepDefaults } from '@software-factory/contract/project'

const DeclaredDefaults = z.object({ project: z.string(), defaults: StepDefaults })
const DeclaredStep = z.object({
  project: z.string(),
  kind: z.string(),
  step: z.object({
    needs: z.array(z.string()).default([]),
    remote: z.boolean().optional(),
    dockerfile: z.string().optional(),
    make: z.string().optional(),
    carry: z.array(z.string()).default([]),
    native: z.boolean().optional(),
    why: z.string().optional(),
  }),
})

/** The steps every project file states, and its `steps.defaults` (a step it does not name takes them): what `stepRuleOf` judges by. */
export async function readDeclaredSteps(tx: SQL) {
  const declared = (
    await tx`
      SELECT p.name AS project, s.key AS kind, s.value AS step
      FROM factory.planning_projects p, jsonb_each(coalesce(p.project -> 'steps', '{}'::jsonb)) AS s`
  ).map((raw: unknown) => DeclaredStep.parse(raw))
  const defaultsOf = new Map<string, z.infer<typeof StepDefaults>>(
    (
      await tx`
      SELECT p.name AS project, p.project -> 'stepDefaults' AS defaults
      FROM factory.planning_projects p
      WHERE p.project -> 'stepDefaults' IS NOT NULL`
    )
      .map((raw: unknown) => DeclaredDefaults.parse(raw))
      .map((row: z.infer<typeof DeclaredDefaults>): [string, z.infer<typeof StepDefaults>] => [
        row.project,
        row.defaults,
      ]),
  )
  const stepsOf = (project: string) =>
    Object.fromEntries(
      declared
        .filter((row: z.infer<typeof DeclaredStep>) => row.project === project)
        .map((row: z.infer<typeof DeclaredStep>) => [row.kind, row.step]),
    )
  return { declared, stepsOf, defaultsOf }
}

export type DeclaredStepRow = Awaited<ReturnType<typeof readDeclaredSteps>>['declared'][number]
