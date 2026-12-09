import { expect, test } from 'claude-code/testing'

import { caption, childOf, childrenOfRun, estimates, metaName, phasesOfRun, timelineOf, workflowLaunches, type PastRun } from '../hooks/register'
import type { LoopSnapshot } from '../types'

const MIN = 60_000

test('a child workflow’s agents count toward the parent phase they ran in, not a phase of their own', async () => {
  const run = {
    workflowName: 'dolf-daily',
    status: 'completed',
    startTime: 0,
    durationMs: 300 * MIN,
    phases: [{ title: 'Plan' }, { title: 'Build' }, { title: 'Report' }],
    workflowProgress: [
      { type: 'workflow_agent', phaseTitle: 'Plan', startedAt: 0 },
      { type: 'workflow_agent', phaseTitle: 'Build', startedAt: 10 * MIN },
      { type: 'workflow_phase', title: '▸ super-squad' },
      { type: 'workflow_agent', phaseTitle: '▸ super-squad', startedAt: 11 * MIN },
      { type: 'workflow_agent', phaseTitle: '▸ super-squad', startedAt: 200 * MIN },
      { type: 'workflow_agent', phaseTitle: 'Report', startedAt: 280 * MIN },
    ],
  }
  expect(phasesOfRun(run)).toEqual({ Plan: 10 * MIN, Build: 270 * MIN, Report: 20 * MIN })
  expect(childrenOfRun(run)).toEqual(['super-squad'])
  expect(childOf('▸ super-squad')).toBe('super-squad')
  expect(childOf('Build')).toBe('')
})

test('once a run hires a child, its estimate comes from past runs that hired the same child', async () => {
  const runs: PastRun[] = [
    { name: 'dolf-daily', at: 4, phases: { Plan: 10 * MIN, Build: 60 * MIN, Report: 5 * MIN } },
    { name: 'dolf-daily', at: 3, phases: { Plan: 10 * MIN, Build: 80 * MIN, Report: 5 * MIN } },
    { name: 'dolf-daily', at: 2, phases: { Plan: 10 * MIN, Build: 300 * MIN }, children: ['super-squad'] },
  ]
  // Before the squad starts nothing says it will: every run counts.
  expect(estimates(runs, 'dolf-daily').byPhase.get('Build')).toBe(80 * MIN)
  const hired = estimates(runs, 'dolf-daily', ['super-squad'])
  expect(hired.byPhase.get('Build')).toBe(300 * MIN)
  expect(hired.runs).toBe(1)
  // Report: no squad run got that far, so every run's Report stands in.
  expect(hired.byPhase.get('Report')).toBe(5 * MIN)
})

test('the caption names the child running inside the phase', async () => {
  const t = timelineOf({
    runId: 'wf_1',
    name: 'dolf-daily',
    titles: ['Plan', 'Sweep', 'Build', 'Integrate', 'Report'],
    starts: new Map([['Plan', 0], ['Sweep', 10 * MIN], ['Build', 60 * MIN]]),
    current: 'Build',
    now: 100 * MIN,
    estimate: { byPhase: new Map([['Build', 300 * MIN], ['Integrate', 30 * MIN], ['Report', 10 * MIN]]), runs: 1 },
    child: 'super-squad',
    source: 'path',
  })
  expect(caption(t)).toBe('dolf-daily · Build 3/5 ▸ super-squad · ~5h left')
})

test('a launch from a script file is found in the transcript by its run id', async () => {
  const use = { message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Workflow', input: { scriptPath: 'C:/repo/.claude/workflows/dolf-daily.js', args: {} } }] } }
  const byName = { message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_2', name: 'Workflow', input: { name: 'dolf-daily' } }] } }
  const answer = { message: { role: 'user', content: [{ tool_use_id: 'toolu_1', type: 'tool_result', content: 'Workflow launched in background. Task ID: w3\nRun ID: wf_38bef65a-b70\nTo resume' }] } }
  const uses = new Map<string, string>()
  // The call and its answer can arrive in different reads of the transcript.
  expect(workflowLaunches([JSON.stringify(use), JSON.stringify(byName)], uses)).toEqual({})
  expect(workflowLaunches(['not json "Workflow"', JSON.stringify(answer)], uses)).toEqual({ 'wf_38bef65a-b70': 'C:/repo/.claude/workflows/dolf-daily.js' })
  // Launched by name: no file to remember (the Workflow tool saves that script itself).
  expect([...uses.keys()]).toEqual([])
})

test('the workflow name comes from the script’s meta', async () => {
  expect(metaName("export const meta = {\n  name: 'dolf-daily',\n  description: 'x',\n  phases: [{ title: 'Plan' }],\n}\n")).toBe('dolf-daily')
  expect(metaName('no meta here')).toBe('')
})

// ---------- the whole mod on a fake disk: a loop launched from its file, then hiring the squad ----------

const SESSION = 'C:/p/proj/sess'
const SCRIPT = 'C:/repo/.claude/workflows/dolf-daily.js'
const WF = `${SESSION}/subagents/workflows/wf_9`
const NOW = Date.parse('2026-12-08T22:00:00Z')

type File = { text: string; mtimeMs: number }
function disk(files: Record<string, File>) {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/$/, '')
  const isDir = (p: string) => Object.keys(files).some(f => f.startsWith(norm(p) + '/'))
  return {
    files,
    exists: (p: string) => norm(p) in files || isDir(p),
    list: (p: string) => {
      const base = norm(p) + '/'
      const names = new Map<string, 'file' | 'dir'>()
      for (const f of Object.keys(files)) if (f.startsWith(base)) { const rest = f.slice(base.length); const [head, ...more] = rest.split('/'); names.set(head!, more.length ? 'dir' : 'file') }
      return [...names].map(([name, kind]) => ({ name, kind, size: kind === 'file' ? files[base + name]!.text.length : 0, mtimeMs: kind === 'file' ? files[base + name]!.mtimeMs : NOW, isLink: false }))
    },
    read: (p: string, offset?: number, length?: number) => { const t = files[norm(p)]!.text; return offset === undefined ? t : t.slice(offset, offset + (length ?? t.length)) },
    stat: (p: string) => ({ kind: 'file', size: files[norm(p)]!.text.length, mtimeMs: files[norm(p)]!.mtimeMs, isLink: false }),
  }
}
const line = (o: unknown) => JSON.stringify(o) + '\n'
const transcriptLine = (o: unknown) => JSON.stringify(o) + '\n'

function loopDisk(withChild: boolean) {
  const started = (agentId: string, label: string, phase: string) => line({ type: 'started', key: `k-${agentId}`, agentId, label, phase })
  const result = (agentId: string) => line({ type: 'result', key: `k-${agentId}`, agentId, result: 'ok' })
  const journal =
    line({ type: 'launched' }) +
    started('a1', 'orchestrator: plan', 'Plan') + result('a1') +
    started('a2', 'sweep r1: desktop', 'Sweep') + result('a2') +
    started('a3', 'tracer crew: focus-tripod', 'Build') +
    (withChild ? started('a4', 'codex: build', '▸ super-squad') : '')
  const agent = (id: string, at: string) => ({ text: line({ timestamp: at }), mtimeMs: NOW - 1000 })
  return disk({
    [`${SESSION}.jsonl`]: {
      text:
        transcriptLine({ message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_9', name: 'Workflow', input: { scriptPath: SCRIPT } }] } }) +
        transcriptLine({ message: { role: 'user', content: [{ tool_use_id: 'toolu_9', type: 'tool_result', content: 'Workflow launched in background.\nRun ID: wf_9\n' }] } }),
      mtimeMs: NOW,
    },
    [SCRIPT]: { text: "export const meta = {\n  name: 'dolf-daily',\n  description: 'loop',\n  phases: [\n    { title: 'Plan' },\n    { title: 'Sweep' },\n    { title: 'Build' },\n    { title: 'Integrate' },\n    { title: 'Report' },\n  ],\n}\n", mtimeMs: NOW },
    [`${WF}/journal.jsonl`]: { text: journal, mtimeMs: NOW - 1000 },
    [`${WF}/agent-a1.jsonl`]: agent('a1', '2026-12-08T20:00:00Z'),
    [`${WF}/agent-a2.jsonl`]: agent('a2', '2026-12-08T20:10:00Z'),
    [`${WF}/agent-a3.jsonl`]: agent('a3', '2026-12-08T21:00:00Z'),
    ...(withChild ? { [`${WF}/agent-a4.jsonl`]: agent('a4', '2026-12-08T21:05:00Z') } : {}),
    // A past squad run of the loop, finished, in another session of the project.
    ['C:/p/proj/old/workflows/wf_old.json']: {
      text: JSON.stringify({
        workflowName: 'dolf-daily', status: 'completed', startTime: 0, durationMs: 400 * MIN,
        phases: [{ title: 'Plan' }, { title: 'Sweep' }, { title: 'Build' }, { title: 'Integrate' }, { title: 'Report' }],
        workflowProgress: [
          { type: 'workflow_agent', phaseTitle: 'Plan', startedAt: 0 },
          { type: 'workflow_agent', phaseTitle: 'Sweep', startedAt: 10 * MIN },
          { type: 'workflow_agent', phaseTitle: 'Build', startedAt: 60 * MIN },
          { type: 'workflow_agent', phaseTitle: '▸ super-squad', startedAt: 61 * MIN },
          { type: 'workflow_agent', phaseTitle: 'Integrate', startedAt: 360 * MIN },
          { type: 'workflow_agent', phaseTitle: 'Report', startedAt: 390 * MIN },
        ],
      }),
      mtimeMs: NOW - 86_400_000,
    },
  })
}

function engine(on: (event: string, hook: (...a: any[]) => unknown) => void, d: ReturnType<typeof disk>) {
  const state = new Map<string, unknown>()
  const store = new Map<string, unknown>()
  let version = 0
  on('session.info', () => ({ value: { transcriptPath: `${SESSION}.jsonl`, sessionId: 'sess', cwd: 'C:/repo' } }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: d.exists(e.path) }))
  on('fs.list', (_: unknown, e: { path: string }) => (d.exists(e.path) ? { value: d.list(e.path) } : { deny: 'no such folder' }))
  on('fs.read', (_: unknown, e: { path: string; offset?: number; length?: number }) => (d.files[e.path.replace(/\\/g, '/')] ? { value: d.read(e.path, e.offset, e.length) } : { deny: 'no such file' }))
  on('fs.stat', (_: unknown, e: { path: string }) => ({ value: d.stat(e.path) }))
  on('store.get', (_: unknown, e: { key: string }) => ({ value: store.get(e.key) }))
  on('store.set', (_: unknown, e: { key: string; value: unknown }) => { store.set(e.key, e.value); return { value: undefined } })
  on('state.get', (_: unknown, e: { key: string }) => ({ value: { value: state.has(e.key) ? state.get(e.key) : e.key === 'isHidden' ? false : null, version } }))
  on('state.set', (_: unknown, e: { key: string; value: unknown }) => { state.set(e.key, e.value); return { value: { isSet: true, version: ++version } } })
  on('command.register', () => ({ value: { command: 'loop-agents' } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  return { state, store }
}

test('a loop launched from its file gets its name and phases, and its squad shows inside Build', async ($, on) => {
  const d = loopDisk(true)
  const { state } = engine(on, d)
  await $.session.start({ cwd: 'C:/repo', surface: 'vscode', isInteractive: true })
  await $.command.run({ command: 'loop-agents', args: 'resync' } as Parameters<typeof $.command.run>[0])
  const snap = state.get('snapshot') as LoopSnapshot
  expect(snap.running).toBe(2)
  expect(snap.phase).toBe('Build ▸ super-squad')
  const t = snap.timelines![0]!
  expect(t.name).toBe('dolf-daily')
  expect(t.source).toBe('path')
  expect(t.phases.map(p => p.title)).toEqual(['Plan', 'Sweep', 'Build', 'Integrate', 'Report'])
  // The squad run's Build (300m) is what this one is measured against: 300 - 60 spent + 30 + 10.
  expect(caption(t)).toBe('dolf-daily · Build 3/5 ▸ super-squad · ~4h 40m left')
})

test('/loop-agents resync says what it found', async ($, on) => {
  engine(on, loopDisk(false))
  await $.session.start({ cwd: 'C:/repo', surface: 'vscode', isInteractive: true })
  const out = await $.command.run({ command: 'loop-agents', args: 'resync' } as Parameters<typeof $.command.run>[0])
  expect(out.text).toContain('Resynced: 1 agent running')
  expect(out.text).toContain('dolf-daily · Build 3/5')
  expect(out.text).toContain('from the file it was launched from')
})
