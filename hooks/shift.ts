import type { EngineInterface as Engine, FsEntry } from 'claude-code'

// The second shift (shift.mjs) is a plain script, not a workflow: it leaves no journal. It keeps every job in
// <shift>/state.json ({ jobs: { <id>: { who, run, status, started, ended } } }) and writes one log per step,
// <shift>/logs/<run>-<id>-<step>.txt, each model call's prompt first as <...>.txt.prompt.txt. Those files say which step a
// job is on and, from finished jobs, how long each step usually takes. A running shift holds its pid in <shift>/shift.lock.

export type ShiftJob = { title?: string; who?: string; run?: string; status?: string; started?: string; ended?: string; kind?: string }
/** Each log of one job: its step ("build", "build.prompt", "test", "peer.prompt", "gate"...) and when it was last written. */
export type LogTimes = Record<string, number>

/** The steps a job goes through, as the band names them. A job whose task has a bench gate has a fourth. */
export const SHIFT_STEPS = ['Build', 'Test', 'Peer review'] as const
export const GATE_STEP = 'Gate'
export const titlesOf = (gated: boolean): string[] => (gated ? [...SHIFT_STEPS, GATE_STEP] : [...SHIFT_STEPS])

/** A job taken as gone when it has been going this long: the backstop for a shift killed without clearing its lock. */
export const SHIFT_STALE_MS = 10 * 60 * 60 * 1000
const LIVE = ['building', 'peer-review']

/** One job's logs, from a listing of the logs folder. */
export function logTimes(entries: { name: string; mtimeMs: number }[], run: string, id: string): LogTimes {
  const prefix = `${run}-${id}-`
  const out: LogTimes = {}
  for (const f of entries) {
    if (!f.name.startsWith(prefix)) continue
    const step = f.name
      .slice(prefix.length)
      .replace(/\.txt\.prompt\.txt$/, '.prompt')
      .replace(/\.txt$/, '')
    out[step] = f.mtimeMs
  }
  return out
}

/** When each step started, as far as the logs say: a model call writes its prompt first, a build's log lands as it ends. */
export function stepStarts(t: LogTimes, started: number | null): Map<string, number> {
  const s = new Map<string, number>()
  const build = t['build.prompt'] ?? started
  if (build != null) s.set('Build', build)
  // Testing starts when the build's answer is in (a job resumed from its worktree has no new build: the test log says it).
  if (t['test'] !== undefined || t['fix.prompt'] !== undefined || t['peer.prompt'] !== undefined) s.set('Test', t['build'] ?? started ?? t['test']!)
  if (t['peer.prompt'] !== undefined) s.set('Peer review', t['peer.prompt'])
  if (t['gate.prompt'] !== undefined) s.set(GATE_STEP, t['gate.prompt'])
  return s
}

/** How long each step of a finished job took: from its start to the next step's start, the last one to the job's end. */
export function stepsOfJob(t: LogTimes, started: number | null, ended: number | null): Record<string, number> {
  const s = stepStarts(t, started)
  const order = [...s.entries()].sort((a, b) => a[1] - b[1])
  const out: Record<string, number> = {}
  order.forEach(([title, at], i) => {
    const end = order[i + 1]?.[1] ?? ended
    if (end != null && end > at) out[title] = end - at
  })
  return out
}

/** One job seen by the band: its step, when each step started, and whether its task has a bench gate. */
export type LiveJob = { id: string; who: string; title: string; run: string; starts: Map<string, number>; current: string; gated: boolean; started: number }
/** Finished jobs' step lengths, apart for gated (tracer bench) and ordinary jobs, newest first. */
export type ShiftPast = { gated: Record<string, number>[]; plain: Record<string, number>[] }
export type ShiftView = { dir: string; jobs: LiveJob[]; past: ShiftPast; done: number }

const ms = (iso?: string): number | null => {
  const t = Date.parse(iso ?? '')
  return Number.isFinite(t) ? t : null
}

/**
 * Reads one shift folder: the jobs running now (a lock held, the job building or in review, started in the last 10 hours),
 * and every finished job's step lengths for the estimates. `gates`: the ids of tasks with a bench gate.
 */
export function shiftView(dir: string, state: { jobs?: Record<string, ShiftJob> }, logs: { name: string; mtimeMs: number }[], isLocked: boolean, gates: Set<string>, now: number): ShiftView {
  const jobs: LiveJob[] = []
  const past: ShiftPast = { gated: [], plain: [] }
  const finished: { at: number; gated: boolean; steps: Record<string, number> }[] = []
  const runs = new Set<string>()
  for (const [id, j] of Object.entries(state.jobs ?? {})) {
    if (!j.run) continue
    const t = logTimes(logs, j.run, id)
    const started = ms(j.started)
    if (LIVE.includes(j.status ?? '')) {
      if (!isLocked || started === null || now - started > SHIFT_STALE_MS) continue
      const gated = gates.has(id)
      const starts = stepStarts(t, started)
      const titles = titlesOf(gated)
      const current = [...starts.keys()].sort((a, b) => titles.indexOf(b) - titles.indexOf(a))[0] ?? 'Build'
      jobs.push({ id, who: j.who ?? '?', title: j.title ?? id, run: j.run, starts, current, gated, started })
      runs.add(j.run)
      continue
    }
    const steps = stepsOfJob(t, started, ms(j.ended))
    if (Object.keys(steps).length) finished.push({ at: started ?? 0, gated: t['gate.prompt'] !== undefined, steps })
  }
  finished.sort((a, b) => b.at - a.at)
  for (const f of finished) (f.gated ? past.gated : past.plain).push(f.steps)
  // Jobs of the runs going now that have already ended (ready, failed...).
  let done = 0
  for (const j of Object.values(state.jobs ?? {})) if (j.run && runs.has(j.run) && !LIVE.includes(j.status ?? '')) done++
  return { dir, jobs, past, done }
}

/** Each step's usual length for a job: the median over the newest 10 finished jobs of the same sort that got through it. */
export function shiftEstimate(past: ShiftPast, gated: boolean): { byPhase: Map<string, number>; runs: number } {
  const pool = gated ? past.gated : past.plain
  const byPhase = new Map<string, number>()
  for (const title of titlesOf(gated)) {
    const xs = pool
      .filter(s => title in s)
      .slice(0, 10)
      .map(s => s[title]!)
      .sort((a, b) => a - b)
    if (!xs.length) continue
    const m = xs.length >> 1
    byPhase.set(title, xs.length % 2 ? xs[m]! : (xs[m - 1]! + xs[m]!) / 2)
  }
  return { byPhase, runs: pool.length }
}

/** The ids of tasks with a bench gate ("gate" in extra-tasks.json or held-tasks.json). */
export function gatedIds(...lists: unknown[]): Set<string> {
  const out = new Set<string>()
  for (const l of lists) {
    const arr = Array.isArray(l) ? l : l && typeof l === 'object' ? Object.values(l as object).flat() : []
    for (const t of arr as { id?: unknown; gate?: unknown }[]) if (t && typeof t.id === 'string' && t.gate) out.add(t.id)
  }
  return out
}

/** A shift folder named in a shell command that runs shift.mjs: `node C:/x/second-shift/shift.mjs` or `cd /c/x/second-shift && node shift.mjs`. */
export function shiftDirOf(command: string): string | undefined {
  if (!/shift\.mjs/.test(command)) return undefined
  const fix = (p: string) => p.replace(/^["']|["']$/g, '').replace(/\\/g, '/').replace(/^\/([a-zA-Z])\//, (_, d: string) => `${d.toUpperCase()}:/`).replace(/\/$/, '')
  const full = command.match(/((?:[a-zA-Z]:[\\/]|\/)[^\s"';&|]*?)[\\/]shift\.mjs/)?.[1]
  if (full) return fix(full)
  const cd = command.match(/\bcd\s+("[^"]+"|'[^']+'|[^\s;&|]+)\s*(?:&&|;)[^|]*\bshift\.mjs/)?.[1]
  return cd && /^(["']?)([a-zA-Z]:[\\/]|\/)/.test(cd) ? fix(cd) : undefined
}

const join = (...parts: string[]) => parts.join('/').replace(/\\/g, '/')

type Cache = { stateAt: number; state: { jobs?: Record<string, ShiftJob> }; gatesAt: number; gates: Set<string> }
const caches = new Map<string, Cache>()
export const clearShiftCache = () => caches.clear()

/** One shift folder from disk, or null when it isn't one. state.json is read again only when it changed. */
export async function readShift($: Engine, dir: string, now: number): Promise<ShiftView | null> {
  const statePath = join(dir, 'state.json')
  if (!(await $.fs.exists(statePath))) return null
  let c = caches.get(dir)
  if (!c) caches.set(dir, (c = { stateAt: -1, state: {}, gatesAt: -1, gates: new Set() }))
  const { mtimeMs } = await $.fs.stat(statePath)
  if (mtimeMs !== c.stateAt) {
    try {
      c.state = JSON.parse((await $.fs.read(statePath)) as string)
      c.stateAt = mtimeMs
    } catch {
      // mid-write: keep the last good copy
    }
  }
  let lock = ''
  try {
    lock = ((await $.fs.read(join(dir, 'shift.lock'))) as string).trim()
  } catch {
    // no lock: no shift running
  }
  const isLocked = /^\d+$/.test(lock)
  const live = Object.values(c.state.jobs ?? {}).some(j => LIVE.includes(j.status ?? ''))
  // Nothing running: no need to list the logs (hundreds of files) every poll.
  if (!isLocked || !live) return { dir, jobs: [], past: { gated: [], plain: [] }, done: 0 }
  {
    let newest = 0
    const lists: unknown[] = []
    for (const name of ['extra-tasks.json', 'held-tasks.json']) {
      try {
        const p = join(dir, name)
        newest = Math.max(newest, (await $.fs.stat(p)).mtimeMs)
        lists.push(JSON.parse((await $.fs.read(p)) as string))
      } catch {
        // missing or mid-write
      }
    }
    if (newest !== c.gatesAt && lists.length) {
      c.gates = gatedIds(...lists)
      c.gatesAt = newest
    }
  }
  let logs: FsEntry[] = []
  try {
    logs = (await $.fs.list(join(dir, 'logs'))).filter(f => f.kind === 'file')
  } catch {
    // no logs yet
  }
  return shiftView(dir, c.state, logs, isLocked, c.gates, now)
}
