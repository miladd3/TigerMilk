import { test } from 'node:test'
import assert from 'node:assert/strict'
import { splitTask } from '../../shared/taskdraft.ts'

test('finds the task an agent wrote, with code blocks inside it', () => {
  const body = 'Goal: retry.\n\n```ts\nretry(3)\n```\n\n- keep $& as it is'
  assert.deepEqual(splitTask(`Here is a draft.\n\n\`\`\`\`tigermilk-task\n# Retry charges\n\n${body}\n\`\`\`\`\n`), { text: 'Here is a draft.', task: { title: 'Retry charges', body } })
  assert.deepEqual(splitTask('```tigermilk-task\nOnly a title\n```'), { text: '', task: { title: 'Only a title', body: '' } })
  const other = 'Not one:\n\n```md\nfactory-task\n```'
  assert.deepEqual(splitTask(other), { text: other })
})
