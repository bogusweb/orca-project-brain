import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHostNames, parseHostNames, remoteHostOf, remoteReason } from '../src/remote.ts'

test('tells this computer from other Orca hosts', () => {
  assert.equal(remoteHostOf({ hostId: 'local', path: '/repo' }), null)
  assert.equal(remoteHostOf({ hostId: null, path: '/repo' }), null)
  assert.deepEqual(remoteHostOf({ hostId: 'runtime:env-1', path: '/srv/repo' }), { kind: 'server', hostId: 'runtime:env-1' })
  assert.deepEqual(remoteHostOf({ hostId: 'ssh:box', path: '/srv/repo' }), { kind: 'ssh', hostId: 'ssh:box' })
  assert.equal(remoteHostOf({ hostId: 'runtime:wsl%3AUbuntu', path: '/home/u/repo' })?.kind, 'wsl')
  assert.equal(remoteHostOf({ hostId: 'local', path: '\\\\wsl.localhost\\Ubuntu\\repo' })?.kind, 'wsl')
})

test('reads host names from orca host list', () => {
  const names = parseHostNames(JSON.stringify({
    ok: true,
    result: {
      hosts: [
        { kind: 'local', name: 'this computer', id: 'local' },
        { kind: 'ssh', name: 'gpu-box', id: 'ssh-1' },
        { kind: 'environment', name: 'Mac mini', id: 'env 1' }
      ]
    }
  }))
  assert.equal(names.get('ssh:ssh-1'), 'gpu-box')
  assert.equal(names.get('runtime:env%201'), 'Mac mini')
  assert.equal(names.has('local'), false)
})

test('host names are read once a minute and fail quietly', async () => {
  let runs = 0
  let clock = 0
  const names = createHostNames(async () => async () => {
    runs += 1
    return JSON.stringify({ result: { hosts: [{ kind: 'environment', name: 'Mac mini', id: 'env-1' }] } })
  }, () => clock)
  assert.equal(await names('runtime:env-1'), 'Mac mini')
  assert.equal(await names('runtime:other'), null)
  assert.equal(runs, 1)
  clock = 61_000
  await names('runtime:env-1')
  assert.equal(runs, 2)
  const broken = createHostNames(async () => async () => { throw new Error('no such command') })
  assert.equal(await broken('runtime:env-1'), null)
  assert.equal(await createHostNames(async () => undefined)('runtime:env-1'), null)
})

test('says where the project lives and what is not served', () => {
  assert.match(remoteReason({ kind: 'server', hostId: 'runtime:e', name: 'Mac mini' }), /Orca server “Mac mini”.*installed on that server/)
  assert.match(remoteReason({ kind: 'ssh', hostId: 'ssh:box', name: null }), /SSH host box.*not serve SSH/)
  assert.match(remoteReason({ kind: 'wsl', hostId: 'local', name: null }), /WSL/)
})
