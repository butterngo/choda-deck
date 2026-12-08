import type { InstrumentedServer } from '../instrumented-server'
import { textResponse } from './types'
import { listBackups, runBackup, type Backupable } from '../../../core/backup-service'

export type BackupToolsDeps = Backupable

export function register(server: InstrumentedServer, svc: BackupToolsDeps, dataDir: string): void {
  server.registerTool(
    'backup_list',
    {
      description:
        'List existing SQLite backups under <dataDir>/backups, newest first. Use before destructive batch ops to confirm a recent backup exists.',
      inputSchema: {}
    },
    async () => textResponse(listBackups(dataDir))
  )

  server.registerTool(
    'backup_create',
    {
      description:
        'Create a SQLite backup at <dataDir>/backups/choda-deck-<YYYY-MM-DD>.db (overwrites same-day file, prunes to 7 newest). Returns the new BackupInfo. Run before risky bulk operations.',
      inputSchema: {}
    },
    async () => textResponse(runBackup(svc, dataDir))
  )
}
