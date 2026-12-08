import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(__dirname, '..')

const DEFAULT_CONFIG = {
  installerUploadFilename: 'PI-Flow-Setup.exe',
  installerShareUrl: 'https://www.jianguoyun.com/p/DejMkhwQnqHPDRjFiKwGIAA',
  manifestShareUrl: 'https://www.jianguoyun.com/p/Dc6smSgQnqHPDRi9iKwGIAA',
}

export function loadReleaseUploadConfig() {
  const configPath = path.join(root, 'release', 'release-upload.config.json')
  if (!fs.existsSync(configPath)) {
    return { ...DEFAULT_CONFIG, configPath }
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    return {
      installerUploadFilename:
        String(parsed.installerUploadFilename ?? DEFAULT_CONFIG.installerUploadFilename).trim() ||
        DEFAULT_CONFIG.installerUploadFilename,
      installerShareUrl:
        String(parsed.installerShareUrl ?? DEFAULT_CONFIG.installerShareUrl).trim() ||
        DEFAULT_CONFIG.installerShareUrl,
      manifestShareUrl:
        String(parsed.manifestShareUrl ?? DEFAULT_CONFIG.manifestShareUrl).trim() ||
        DEFAULT_CONFIG.manifestShareUrl,
      configPath,
    }
  } catch {
    return { ...DEFAULT_CONFIG, configPath }
  }
}
