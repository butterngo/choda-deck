// TASK-1175 — resolve the sync remote from env. Moved from
// companion/sync-actions.ts (TASK-3594) when the adapter dropped its Pull/Push
// routes; `choda-deck sync backfill` is now its only caller.

import { readFileSync } from 'fs'
import { KeycloakTokenProvider } from '../../core/sync/keycloak-token-provider'

// Thrown when the laptop isn't sync-capable (no remote configured). The caller
// maps it to a reported failure — never a silent no-op (AC-3).
export class SyncNotConfiguredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SyncNotConfiguredError'
  }
}

export interface RemoteConfig {
  remoteUrl: string
  token: string
  // Per-request token provider (Keycloak refresh flow). When set it wins over
  // the static token, so a long run survives the OAuth remote's ~300s access-TTL.
  getToken?: () => Promise<string>
}

// Read a secret from an env var, or from `<NAME>_FILE` pointing at a gitignored
// file (sensitive_information/). Trims trailing newline.
function readEnvOrFile(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name]
  if (direct) return direct
  const file = env[`${name}_FILE`]
  if (file) {
    try {
      return readFileSync(file, 'utf8').trim()
    } catch {
      return undefined
    }
  }
  return undefined
}

// Resolve the remote from env exactly as the CLI `sync pull` does. Missing
// CHODA_PULL_REMOTE_URL = not sync-capable.
//
// Auth precedence: if the Keycloak ROPC creds (issuer + clientId + username +
// password) all resolve, use a refresh-capable KeycloakTokenProvider so a
// long-running adapter keeps syncing past the ~300s access-token TTL (the static
// bearer alone dies at ~5 min against the OAuth remote — TASK-1108 §companion).
// Otherwise fall back to the static CHODA_PULL_REMOTE_TOKEN / MCP_HTTP_TOKEN.
export function resolveRemoteConfig(env: NodeJS.ProcessEnv = process.env): RemoteConfig {
  const remoteUrl = env.CHODA_PULL_REMOTE_URL
  if (!remoteUrl) {
    throw new SyncNotConfiguredError(
      'sync is not configured — set CHODA_PULL_REMOTE_URL (run the laptop with CHODA_BACKEND=sync) to enable Pull/Push'
    )
  }
  const token = env.CHODA_PULL_REMOTE_TOKEN ?? env.MCP_HTTP_TOKEN ?? ''

  const issuer = env.CHODA_SYNC_OIDC_ISSUER ?? env.MCP_OIDC_ISSUER
  const clientId = env.CHODA_SYNC_OIDC_CLIENT_ID ?? env.MCP_OIDC_CLIENT_ID
  const username = readEnvOrFile(env, 'CHODA_SYNC_OIDC_USERNAME')
  const password = readEnvOrFile(env, 'CHODA_SYNC_OIDC_PASSWORD')
  const clientSecret =
    readEnvOrFile(env, 'CHODA_SYNC_OIDC_CLIENT_SECRET') ?? readEnvOrFile(env, 'MCP_OIDC_CLIENT_SECRET')

  if (issuer && clientId && username && password) {
    const provider = new KeycloakTokenProvider({ issuer, clientId, clientSecret, username, password })
    return { remoteUrl, token, getToken: () => provider.getToken() }
  }
  return { remoteUrl, token }
}
