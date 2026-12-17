import { describe, it, expect } from 'vitest'
import { isBroken, readPinned, pickNode } from '../test-node.mjs'

const readPin = (v: string) => () => v
const noFile = () => {
  throw new Error('ENOENT')
}
const fnmGives = (path: string) => () => ({ status: 0, stdout: `${path}\n` })
const fnmFails = () => ({ status: 1, stdout: '' })

describe('isBroken', () => {
  it('flags 24.15.0 on win32 only', () => {
    expect(isBroken('v24.15.0', 'win32')).toBe(true)
    expect(isBroken('v24.15.0', 'linux')).toBe(false)
    expect(isBroken('v24.22.1', 'win32')).toBe(false)
  })
})

describe('readPinned', () => {
  it('normalises to a v-prefixed version and treats a missing file as null', () => {
    expect(readPinned('/r', readPin('24.22.1\n'))).toBe('v24.22.1')
    expect(readPinned('/r', readPin('v24.22.1'))).toBe('v24.22.1')
    expect(readPinned('/r', noFile)).toBeNull()
  })
})

describe('pickNode', () => {
  it('keeps the current node when it is not broken, without calling fnm', () => {
    const r = pickNode({
      root: '/r',
      version: 'v24.22.1',
      platform: 'win32',
      execPath: 'C:/node.exe',
      run: () => {
        throw new Error('fnm must not be called')
      }
    })
    expect(r).toEqual({ execPath: 'C:/node.exe', note: null })
  })

  it('switches a broken runtime to the pinned one that fnm provides', () => {
    const r = pickNode({
      root: '/r',
      version: 'v24.15.0',
      platform: 'win32',
      execPath: 'C:/bad/node.exe',
      read: readPin('24.22.1'),
      run: fnmGives('C:/good/node.exe')
    })
    expect(r.execPath).toBe('C:/good/node.exe')
    expect(r.note).toContain('v24.22.1')
  })

  it('throws a fix-it message when fnm cannot provide the pinned runtime', () => {
    expect(() =>
      pickNode({
        root: '/r',
        version: 'v24.15.0',
        platform: 'win32',
        read: readPin('24.22.1'),
        run: fnmFails
      })
    ).toThrow(/fnm use 24\.22\.1|fnm use v24\.22\.1/)
  })

  it('throws when there is no pin, or the pin is itself broken', () => {
    expect(() =>
      pickNode({ root: '/r', version: 'v24.15.0', platform: 'win32', read: noFile, run: fnmFails })
    ).toThrow(/aborts vitest workers/)
    expect(() =>
      pickNode({
        root: '/r',
        version: 'v24.15.0',
        platform: 'win32',
        read: readPin('24.15.0'),
        run: fnmGives('x')
      })
    ).toThrow(/aborts vitest workers/)
  })
})
