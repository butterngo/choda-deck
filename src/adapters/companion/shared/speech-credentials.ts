import * as path from 'path'

/** Default credentials location: the repo-root sensitive_information/ beside dataDir. */
export function defaultSpeechCredentialsFile(dataDir: string | undefined): string | undefined {
  if (process.env.CHODA_SPEECH_CREDENTIALS_FILE) return process.env.CHODA_SPEECH_CREDENTIALS_FILE
  if (!dataDir) return undefined
  return path.join(dataDir, '..', 'sensitive_information', 'azure-speech.txt')
}
