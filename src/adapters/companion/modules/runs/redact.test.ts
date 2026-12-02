// TASK-2759 — the redaction guarantees, moved with redact.ts (TASK-3594).

import { describe, it, expect } from 'vitest'
import { cap, redact } from './redact'

describe('redact', () => {
  it('turns `host 10.20.30.40 ok` into `host [ip] ok`', () => {
    expect(redact('host 10.20.30.40 ok')).toBe('host [ip] ok')
  })

  it('turns a line `password: x` into `[line redacted]` and leaves the next line unchanged', () => {
    expect(redact('password: x\nnext line 1.2')).toBe('[line redacted]\nnext line 1.2')
  })
})

describe('cap', () => {
  it('cuts a 20000-character string to 16000 characters plus `\\n[truncated]`', () => {
    expect(cap('a'.repeat(20000))).toBe('a'.repeat(16000) + '\n[truncated]')
  })

  it('returns a 15999-character string unchanged', () => {
    const s = 'b'.repeat(15999)
    expect(cap(s)).toBe(s)
  })
})
