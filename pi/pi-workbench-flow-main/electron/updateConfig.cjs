/** Main-process update manifest. The renderer cannot override this URL. */
const DEFAULT_UPDATE_MANIFEST_URL = 'https://www.jianguoyun.com/p/Dc6smSgQnqHPDRi9iKwGIAA'

function resolveUpdateManifestUrl() {
  const fromEnv = String(process.env.APP_UPDATE_MANIFEST_URL ?? '').trim()
  return fromEnv || DEFAULT_UPDATE_MANIFEST_URL
}

module.exports = {
  DEFAULT_UPDATE_MANIFEST_URL,
  resolveUpdateManifestUrl,
}
