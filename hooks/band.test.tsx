import { expect, test } from 'claude-code/testing'

const ABOVE = {
  plugin: 'context-band',
  component: 'AbovePrompt',
  props: { bodyColumns: 120, hasSurvey: false, view: {} },
} as const

test('the band draws context, ratio and the cache warning', async ($, on) => {
  on('state.get', () => ({
    value: {
      value: {
        session: 's', transcript: '', startLoad: 60000, startMeasured: true, lastCtx: 240000,
        cacheRead: 5_000_000, cacheWrite: 300000, input: 10, output: 20000, messages: 40, prompts: 10,
        lastAt: 1, lapsed: true, note: '', busy: false, pendingMove: null,
      },
      version: 1,
    },
  }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: 240000, window: 1000000 }, rateLimits: [] } }))

  const term = await $.ui.mount({ ...ABOVE, surface: 'terminal' } as never)
  expect((await term.find({ type: 'Text', text: /Context 240K/ }))?.text).toBeTruthy()
  expect((await term.find({ type: 'Text', text: /Switch soon 4\.0× · pays off if 2\+ more messages/ }))?.text).toBeTruthy()
  expect((await term.find({ type: 'Text', text: /cache may have expired/ }))?.text).toBeTruthy()
  await term.unmount()

  const desk = await $.ui.mount({ ...ABOVE, surface: 'desktop' } as never)
  const svg = await desk.find({ type: 'Svg' })
  expect(String((svg as any)?.props?.alt ?? (svg as any)?.text ?? '')).toContain('Switch soon 4.0× · pays off if 2+ more messages')
  expect((await desk.find({ type: 'Text', text: /cache may have expired/ }))?.text).toBeTruthy()
  await desk.unmount()
})
