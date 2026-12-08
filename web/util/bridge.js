// Kept dependency-free: build.cjs embeds this same module in the shipped page.
function socketUrl(location) {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`
}

function noteUrl(id) {
  return '/node/' + encodeURIComponent(id)
}

function imageUrl(src, file) {
  if (typeof src !== 'string') return null
  const name = src.replace(/^file:/i, '')
  if (!name || /^\/\/|^[a-z][a-z0-9+.-]*:|\\/i.test(name)) return null
  const local = /^(?:\/|~\/)/.test(name) ? name : String(file).replace(/[^/]*$/, '') + name.replace(/^\.\//, '')
  return '/img/' + encodeURIComponent(local)
}

// uniorg-rehype applies encodeURI to file links before creating the img.
// Undo that presentation-layer encoding, not any literal % escapes in the note.
function parsedImageSrc(src, markdown) {
  if (!markdown && !/^file:/i.test(src)) return src
  try { return decodeURI(src) } catch { return src }
}

module.exports = {socketUrl, noteUrl, imageUrl, parsedImageSrc}