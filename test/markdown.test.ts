import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withoutTitleHeading } from '../src/frame/markdown.ts'

test('withoutTitleHeading drops a leading H1 equal to the title', () => {
  assert.equal(withoutTitleHeading('# Deploy\n\nRun it.', 'Deploy'), '\nRun it.')
  assert.equal(withoutTitleHeading('\n  # Deploy  \r\nRun it.', 'Deploy'), 'Run it.')
  assert.equal(withoutTitleHeading('# Deploy', ' Deploy '), '')
})

test('withoutTitleHeading keeps everything else', () => {
  assert.equal(withoutTitleHeading('# Other\nBody', 'Deploy'), '# Other\nBody')
  assert.equal(withoutTitleHeading('## Deploy\nBody', 'Deploy'), '## Deploy\nBody')
  assert.equal(withoutTitleHeading('Intro\n# Deploy', 'Deploy'), 'Intro\n# Deploy')
})
