import { expect, test } from 'claude-code/testing'

const ABOVE = {
  plugin: 'context-band',
  component: 'AbovePrompt',
  props: { bodyColumns: 120, hasSurvey: false, view: {} },
} as const

function engine(on: any, answer: string, draft = '') {
  const log = { asks: 0, forks: 0, writes: [] as string[], copies: [] as string[], fills: [] as string[], sent: 0 }
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 200000, window: 1000000 }, rateLimits: [] } }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_: any, e: any) => {
    log.asks += 1
    return { result: { answers: { [e.questions[0].question]: answer } } }
  })
  on('model.fork', () => {
    log.forks += 1
    return { value: { isAnswered: true, text: 'TITLE: Episode 3 edit\n## Status\n- x', usage: { input_tokens: 1, output_tokens: 50, cache_read_input_tokens: 199000, cache_creation_input_tokens: 10 } } }
  })
  on('session.cwd', () => ({ value: '/p' }))
  on('session.id', () => ({ value: 'sid' }))
  on('clock.now', () => ({ value: Date.UTC(2026, 11, 1, 9, 5) }))
  on('fs.write', (_: any, e: any) => { log.writes.push(`${e.path}\n${e.text}`); return { value: undefined } })
  on('ui.copy', (_: any, e: any) => { log.copies.push(e.text); return { value: { isCopied: true } } })
  on('prompt.read', () => ({ value: { text: draft, cursor: 0 } }))
  on('prompt.fill', (_: any, e: any) => { log.fills.push(e.text); return { isFilled: true } })
  on('prompt.submit', () => { log.sent += 1; return { drop: 'test' } })
  on('command.run', () => { log.sent += 1; return { text: '' } })
  on('ui.toast', () => ({ value: undefined }))
  return log
}

test('a press writes the note and sends the open request once', async ($, on) => {
  const log = engine(on, 'open')
  const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop' } as never)
  await ui.press({ key: 'devir' })
  expect(log.forks).toBe(1)
  expect(log.writes.length).toBe(1)
  expect(log.sent).toBe(1)
  expect(log.fills.length).toBe(0)
  expect(log.asks).toBe(0)
  expect(log.writes[0]).toContain('/p/handover-notes/')
  await ui.unmount()
})

test('scheduled tasks go into the note, wait while the new session is not open yet, and are deleted once it is', async ($, on) => {
  const log = engine(on, 'open')
  const deleted: string[] = []
  on('turn.complete', () => ({ text: '' }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }))
  on('tool.call', { tool: 'CronList' }, () => ({
    result: { jobs: [{ id: 'c1', cron: '*/30 * * * *', humanSchedule: 'every 30 min', prompt: 'check the queue', recurring: true }] },
  }))
  on('tool.call', { tool: 'CronDelete' }, (_: any, e: any) => {
    deleted.push(e.id)
    return { result: { id: e.id } }
  })
  let listCalls = 0
  on('mcp.call', () => {
    listCalls += 1
    const text = listCalls <= 2 ? '[]' : '[{"sessionId": "local_11111111-2222-3333-4444-555555555555"}]'
    return { value: { content: [{ type: 'text', text }], isError: false } }
  })
  const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop' } as never)
  await ui.press({ key: 'devir' })
  expect(log.writes[0]).toContain('## Moved scheduled tasks')
  expect(log.writes[0]).toContain('check the queue')
  expect(deleted.length).toBe(0)
  await $.turn.complete({ answer: 'proposed', durationMs: 1, isAborted: false, turnId: 't1', reason: 'end_turn' } as never)
  await new Promise(r => setTimeout(r, 50))
  expect(deleted.length).toBe(0)
  await $.turn.complete({ answer: 'opened', durationMs: 1, isAborted: false, turnId: 't2', reason: 'end_turn' } as never)
  await new Promise(r => setTimeout(r, 50))
  expect(deleted).toEqual(['c1'])
  await ui.unmount()
})

test('nothing to fork: one message asks Claude to write the note and open the session', async ($, on) => {
  const sent: string[] = []
  let forks = 0
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 200000, window: 1000000 }, rateLimits: [] } }))
  on('model.fork', () => { forks += 1; return { value: { isAnswered: false, reason: 'nothing-to-fork' } } })
  on('tool.call', { tool: 'CronList' }, () => ({ result: { jobs: [] } }))
  on('mcp.call', () => ({ value: { content: [{ type: 'text', text: '[]' }], isError: false } }))
  on('session.cwd', () => ({ value: '/p' }))
  on('session.id', () => ({ value: 'sid' }))
  on('clock.now', () => ({ value: Date.UTC(2026, 11, 1, 9, 5) }))
  on('fs.write', () => ({ value: undefined }))
  on('prompt.submit', (_: any, e: any) => { sent.push(e.text); return { drop: 'test' } })
  on('ui.toast', () => ({ value: undefined }))
  const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop' } as never)
  await ui.press({ key: 'devir' })
  expect(forks).toBe(1)
  expect(sent.length).toBe(1)
  expect(sent[0]).toContain('Write a handover note')
  expect(sent[0]).toContain('/p/handover-notes/')
  expect(sent[0]).toContain('start_session')
  await ui.unmount()
})
