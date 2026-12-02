import { describe, it, expect } from 'vitest'
import { resolveRemoteConfig, SyncNotConfiguredError } from './sync-remote-config'

describe('resolveRemoteConfig (AC-3 guard)', () => {
  it('throws SyncNotConfiguredError when CHODA_PULL_REMOTE_URL is unset', () => {
    expect(() => resolveRemoteConfig({})).toThrow(SyncNotConfiguredError)
  })

  it('resolves url + token (falling back to MCP_HTTP_TOKEN)', () => {
    expect(resolveRemoteConfig({ CHODA_PULL_REMOTE_URL: 'http://r', MCP_HTTP_TOKEN: 'k' })).toEqual({
      remoteUrl: 'http://r',
      token: 'k'
    })
  })

  it('stays on the static token when OIDC creds are incomplete (no getToken)', () => {
    const cfg = resolveRemoteConfig({
      CHODA_PULL_REMOTE_URL: 'http://r',
      MCP_HTTP_TOKEN: 'k',
      CHODA_SYNC_OIDC_ISSUER: 'http://id/realms/demo',
      CHODA_SYNC_OIDC_CLIENT_ID: 'c'
      // username/password missing → refresh mode does NOT engage
    })
    expect(cfg.getToken).toBeUndefined()
  })

  it('engages refresh mode (getToken) when issuer+clientId+username+password all resolve', () => {
    const cfg = resolveRemoteConfig({
      CHODA_PULL_REMOTE_URL: 'http://r',
      CHODA_SYNC_OIDC_ISSUER: 'http://id/realms/demo',
      CHODA_SYNC_OIDC_CLIENT_ID: 'c',
      CHODA_SYNC_OIDC_USERNAME: 'u',
      CHODA_SYNC_OIDC_PASSWORD: 'p'
    })
    expect(typeof cfg.getToken).toBe('function')
  })
})
