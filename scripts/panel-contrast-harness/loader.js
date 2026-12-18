(function () {
  const chunks = new Map()
  const cache = new Map()
  window.__pluginDef = null
  window.__ModuleLoader__ = {
    load(def) {
      if (def.chunk !== undefined) chunks.set(def.chunk, def)
      else window.__pluginDef = def
    },
  }
  window.__getChunk = function getChunk(name) {
    const key = String(name).replace(/^\.\//, '')
    if (cache.has(key)) return cache.get(key)
    const def = chunks.get(key)
    if (def === undefined) throw new Error('missing chunk ' + key)
    const req = (spec) => {
      if (typeof spec === 'string' && spec.startsWith('./')) return getChunk(spec.slice(2))
      throw new Error('unexpected chunk dep ' + spec)
    }
    const exports = def.factory(req)
    cache.set(key, exports)
    return exports
  }
})()
