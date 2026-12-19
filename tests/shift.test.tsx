import { expect, test } from 'claude-code/testing'

import { caption } from '../hooks/register'
import { gatedIds, logTimes, shiftDirOf, shiftEstimate, shiftView, stepsOfJob } from '../hooks/shift'
import type { LoopSnapshot } from '../types'

const MIN = 60_000
const NOW = Date.parse('2026-12-19T18:00:00Z')
const at = (m: number) => NOW - m * MIN
const iso = (m: number) => new Date(at(m)).toISOString()

test('a shell command that runs shift.mjs names the shift folder', async () => {
  expect(shiftDirOf('node C:/Users/me/WORK/second-shift/shift.mjs run --max 6')).toBe('C:/Users/me/WORK/second-shift')
  expect(shiftDirOf('cd /c/Users/me/WORK/second-shift && node shift.mjs status')).toBe('C:/Users/me/WORK/second-shift')
  expect(shiftDirOf('node "C:\\Users\\me\\second-shift\\shift.mjs" plan')).toBe('C:/Users/me/second-shift')
  expect(shiftDirOf('node shift.mjs status')).toBeUndefined()
  expect(shiftDirOf('git status')).toBeUndefined()
})

test('a finished job’s steps run from one log to the next, the last to its end', async () => {
  const logs = [
    { name: 'r1-a-build.txt.prompt.txt', mtimeMs: at(100) },
    { name: 'r1-a-build.txt', mtimeMs: at(60) },
    { name: 'r1-a-test.txt', mtimeMs: at(45) },
    { name: 'r1-a-peer.txt.prompt.txt', mtimeMs: at(40) },
    { name: 'r1-a-peer.txt', mtimeMs: at(30) },
    { name: 'r1-ab-build.txt.prompt.txt', mtimeMs: at(5) },
  ]
  const t = logTimes(logs, 'r1', 'a')
  expect(Object.keys(t).sort()).toEqual(['build', 'build.prompt', 'peer', 'peer.prompt', 'test'])
  expect(stepsOfJob(t, at(101), at(20))).toEqual({ Build: 40 * MIN, Test: 20 * MIN, 'Peer review': 20 * MIN })
})

test('only tasks with a bench gate get the Gate step', async () => {
  expect([...gatedIds([{ id: 'x', gate: 'bar' }, { id: 'y' }], { held: [{ id: 'z', gate: '24/27' }] })].sort()).toEqual(['x', 'z'])
})

const STATE = {
  jobs: {
    // finished gated jobs: Build 4h, Test 30m, Peer 1h, Gate 20m
    old1: { who: 'codex', run: 'r0', status: 'approved', started: iso(2000), ended: iso(2000 - 350) },
    old2: { who: 'glm', run: 'r0', status: 'sent-back', started: iso(1600), ended: iso(1600 - 350) },
    join: { who: 'glm', run: 'r5', status: 'building', started: iso(90), title: 'Tracer team, stage 5: join' },
    done1: { who: 'gemini', run: 'r5', status: 'ready', started: iso(300), ended: iso(200) },
  },
}
const gatedLogs = (run: string, id: string, start: number) => [
  { name: `${run}-${id}-build.txt.prompt.txt`, mtimeMs: at(start) },
  { name: `${run}-${id}-build.txt`, mtimeMs: at(start - 240) },
  { name: `${run}-${id}-test.txt`, mtimeMs: at(start - 260) },
  { name: `${run}-${id}-peer.txt.prompt.txt`, mtimeMs: at(start - 270) },
  { name: `${run}-${id}-gate.txt.prompt.txt`, mtimeMs: at(start - 330) },
]
const LOGS = [...gatedLogs('r0', 'old1', 2000), ...gatedLogs('r0', 'old2', 1600), { name: 'r5-join-build.txt.prompt.txt', mtimeMs: at(90) }]

test('a running job shows on its step, measured against finished jobs of the same sort', async () => {
  const v = shiftView('C:/s', STATE, LOGS, true, new Set(['join']), NOW)
  expect(v.jobs.map(j => [j.id, j.current, j.gated])).toEqual([['join', 'Build', true]])
  expect(v.done).toBe(1)
  const e = shiftEstimate(v.past, true)
  expect(e.byPhase.get('Build')).toBe(240 * MIN)
  expect(e.byPhase.get('Gate')).toBe(20 * MIN)
  expect(e.runs).toBe(2)
})

test('no lock, or a job older than 10 hours, is not running', async () => {
  expect(shiftView('C:/s', STATE, LOGS, false, new Set(), NOW).jobs).toEqual([])
  const old = { jobs: { j: { who: 'glm', run: 'r', status: 'building', started: iso(11 * 60) } } }
  expect(shiftView('C:/s', old, [], true, new Set(), NOW).jobs).toEqual([])
})

// ---------- the whole mod on a fake disk: no workflow in this chat, a shift running in its folder ----------

const SESSION = 'C:/Users/me/.claude/projects/proj/sess'
const SHIFT = 'C:/Users/me/Documents/WORK/disc-golf-prototypes/second-shift'

function engine(on: (event: string, hook: (...a: any[]) => unknown) => void, files: Record<string, { text: string; mtimeMs: number }>) {
  const state = new Map<string, unknown>()
  const store = new Map<string, unknown>()
  let version = 0
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/$/, '')
  const isDir = (p: string) => Object.keys(files).some(f => f.startsWith(norm(p) + '/'))
  on('session.info', () => ({ value: { transcriptPath: `${SESSION}.jsonl`, sessionId: 'sess', cwd: 'C:/Users/me/Documents/WORK/disc-golf-prototypes/caddie' } }))
  on('session.cwd', () => ({ value: 'C:/Users/me/Documents/WORK/disc-golf-prototypes/caddie' }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: norm(e.path) in files || isDir(e.path) }))
  on('fs.list', (_: unknown, e: { path: string }) => {
    if (!isDir(e.path)) return { deny: 'no such folder' }
    const base = norm(e.path) + '/'
    const names = new Map<string, 'file' | 'dir'>()
    for (const f of Object.keys(files)) if (f.startsWith(base)) { const [head, ...more] = f.slice(base.length).split('/'); names.set(head!, more.length ? 'dir' : 'file') }
    return { value: [...names].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: kind === 'file' ? files[base + name]!.mtimeMs : NOW, isLink: false })) }
  })
  on('fs.read', (_: unknown, e: { path: string }) => (files[norm(e.path)] ? { value: files[norm(e.path)]!.text } : { deny: 'no such file' }))
  on('fs.stat', (_: unknown, e: { path: string }) => (files[norm(e.path)] ? { value: { kind: 'file', size: files[norm(e.path)]!.text.length, mtimeMs: files[norm(e.path)]!.mtimeMs, isLink: false } } : { deny: 'no such file' }))
  on('store.get', (_: unknown, e: { key: string }) => ({ value: store.get(e.key) }))
  on('store.set', (_: unknown, e: { key: string; value: unknown }) => { store.set(e.key, e.value); return { value: undefined } })
  on('state.get', (_: unknown, e: { key: string }) => ({ value: { value: state.has(e.key) ? state.get(e.key) : e.key === 'isHidden' ? false : null, version } }))
  on('state.set', (_: unknown, e: { key: string; value: unknown }) => { state.set(e.key, e.value); return { value: { isSet: true, version: ++version } } })
  on('command.register', () => ({ value: { command: 'loop-agents' } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  return { state }
}

function shiftDisk(lock: string) {
  const files: Record<string, { text: string; mtimeMs: number }> = {
    [`${SESSION}.jsonl`]: { text: '', mtimeMs: NOW },
    [`${SHIFT}/state.json`]: { text: JSON.stringify(STATE), mtimeMs: at(1) },
    [`${SHIFT}/shift.lock`]: { text: lock, mtimeMs: at(90) },
    [`${SHIFT}/extra-tasks.json`]: { text: JSON.stringify([{ id: 'join', gate: '24 of 27' }]), mtimeMs: at(100) },
  }
  for (const l of LOGS) files[`${SHIFT}/logs/${l.name}`] = { text: 'x', mtimeMs: l.mtimeMs }
  return files
}

test('a running shift shows on the line with no workflow in the chat, and resync reports it', async ($, on) => {
  const { state } = engine(on, shiftDisk('37572'))
  await $.session.start({ cwd: 'C:/repo', surface: 'vscode', isInteractive: true })
  const out = await $.command.run({ command: 'loop-agents', args: 'resync' } as Parameters<typeof $.command.run>[0])
  const snap = state.get('snapshot') as LoopSnapshot
  expect(snap.running).toBe(1)
  expect(snap.phase).toBe('Build (second-shift)')
  expect(snap.labels).toEqual(['glm: Tracer team, stage 5: join'])
  const t = snap.timelines![0]!
  expect(t.phases.map(p => p.title)).toEqual(['Build', 'Test', 'Peer review', 'Gate'])
  // 240m usual build - 90m spent, then test 30 + peer 60 + gate 20.
  expect(caption(t)).toBe('second-shift join (glm) · Build 1/4 · ~4h 20m left')
  expect(out.text).toContain('Resynced: 1 agent running')
  expect(out.text).toContain('second-shift join (glm) · Build 1/4')
  expect(out.text).toContain('estimate from 2 finished jobs like it')
})

test('a shift that cleared its lock is gone from the line', async ($, on) => {
  const { state } = engine(on, shiftDisk(''))
  await $.session.start({ cwd: 'C:/repo', surface: 'vscode', isInteractive: true })
  const out = await $.command.run({ command: 'loop-agents', args: 'resync' } as Parameters<typeof $.command.run>[0])
  expect(state.get('snapshot') ?? null).toBe(null)
  expect(out.text).toContain('no workflow or second-shift job running now')
})
