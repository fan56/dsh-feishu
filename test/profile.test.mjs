import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveProfileLabel } from '../lib/profile.js'

function fakeCtx(services) {
  return { get: name => services[name] }
}

test('resolveProfileLabel prefers profileContext.name', () => {
  const ctx = fakeCtx({ profileContext: { name: 'desktop', dir: '/home/u/.dsh/profiles/web' } })
  assert.equal(resolveProfileLabel(ctx, { DSH_PROFILE: 'env', DSH_PROFILE_DIR: '/x/envdir' }), 'desktop')
})

test('resolveProfileLabel falls back to DSH_PROFILE, then dir basename, then DSH_PROFILE_DIR', () => {
  const ctx0 = fakeCtx({})
  assert.equal(resolveProfileLabel(ctx0, { DSH_PROFILE: 'web' }), 'web')
  const ctx1 = fakeCtx({ profileContext: { dir: '/home/u/.dsh/profiles/tui' } })
  assert.equal(resolveProfileLabel(ctx1, {}), 'tui')
  assert.equal(resolveProfileLabel(ctx0, { DSH_PROFILE_DIR: '/home/u/.dsh/profiles/opentui/' }), 'opentui')
})

test('resolveProfileLabel returns undefined for a throwing or empty context', () => {
  assert.equal(resolveProfileLabel({ get() { throw new Error('no inject') } }, {}), undefined)
  assert.equal(resolveProfileLabel(fakeCtx({}), {}), undefined)
  assert.equal(resolveProfileLabel(fakeCtx({ profileContext: { name: '   ' } }), {}), undefined)
})
