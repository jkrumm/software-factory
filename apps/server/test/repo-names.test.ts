import { describe, expect, test } from 'bun:test'
import { repoNameOf } from '../src/domains/planning/sync.ts'

describe('the name of a repo text', () => {
  test('a name stays, a path and a worktree path are their main checkout directory name', () => {
    expect(repoNameOf('software-factory')).toBe('software-factory')
    expect(repoNameOf('/Users/x/SourceRoot/software-factory')).toBe('software-factory')
    expect(repoNameOf('/Users/x/SourceRoot/software-factory/')).toBe('software-factory')
    expect(repoNameOf('/Users/x/SourceRoot/software-factory/.claude/worktrees/factory-757-1')).toBe('software-factory')
    expect(repoNameOf('/')).toBe('/')
  })
})
