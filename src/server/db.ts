import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {redis} from '@devvit/web/server'
import type {T3} from '@devvit/web/shared'
import {
  type Community,
  type CrownResult,
  DAY_MS,
  type FinishInput,
  type Ghost,
  type Mode,
  type Player,
  type Preview,
  type RankedStatus,
  type RunRef,
  type RunResult,
  type Standing,
  type StartedRun,
  type Today,
  utcDate,
} from '../shared/api.ts'
import {elementKinds} from '../shared/elements.ts'
import {
  ELEMENTS_MAZE_VERSION,
  generateMaze,
  type Maze,
  mazeDay,
} from '../shared/maze.ts'
import {COUNTDOWN_MS, MAX_TIME_MS, replayRun} from '../shared/replay.ts'
import {
  costliestTrap,
  FIRST_TRAP_DATE,
  type SignedTrap,
  TRAP_LIMIT,
  type TrapAccess,
  type TrapBoard,
  type TrapChoice,
  trapKinds,
  validateTrap,
  withTraps,
} from '../shared/traps.ts'

export type Puzzle = {date: string; version: number}
type Placement = {userId: string; trap: SignedTrap}
type PendingTraps = {postId: T3; placements: Placement[]}
type Session = {
  id: string
  startedAt: number
  opponents: Standing[]
  training?: true // Older practice sessions used the daily maze.
  trainingVersion?: number // Earlier training sessions used the post version.
  abandoned?: boolean
  result?: RunResult
}
const SESSION_MS = MAX_TIME_MS + 120_000
const TOP_GHOSTS = 5

export const puzzleKey = (postId: T3) => `maze:${postId}`
const leaderboardKey = (postId: T3) => `runs:${postId}`
const pendingTrapsKey = (date: string) => `traps:${date}`
const frozenMazeKey = (date: string) => `ghost-run:maze:${date}`
const replayKey = (postId: T3, userId: string) => `replay:${postId}:${userId}`
const playedKey = (postId: T3, userId: string) => `played:${postId}:${userId}`
const streakKey = (userId: string) => `streak:${userId}`
const sessionKey = (postId: T3, userId: string, run: RunRef) =>
  run.mode === 'ranked'
    ? playedKey(postId, userId)
    : `session:${postId}:${userId}:${run.attemptId}`

export class RunError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function parse<T>(raw: string | null | undefined): T | null {
  return raw ? JSON.parse(raw) : null
}

async function getPuzzle(postId: T3) {
  const puzzle = parse<Puzzle>(await redis.get(puzzleKey(postId)))
  if (!puzzle) throw new RunError(404, 'This maze is unavailable.')
  return puzzle
}

const followingDate = (date: string) => utcDate(Date.parse(date) + DAY_MS)

export async function freezeDailyMaze({date, version}: Puzzle): Promise<Maze> {
  const frozen = frozenMazeKey(date)
  const stored = parse<Maze>(await redis.get(frozen))
  if (stored) return stored

  const base = generateMaze(date, version)
  if (date < FIRST_TRAP_DATE) {
    if (await redis.set(frozen, JSON.stringify(base), {nx: true})) return base
    const winner = parse<Maze>(await redis.get(frozen))
    if (winner) return winner
    throw new RunError(503, 'The daily maze is opening. Try again.')
  }

  const pending = pendingTrapsKey(date)
  for (let attempt = 0; attempt < 8; attempt++) {
    const txn = await redis.watch(frozen, pending)
    let inMulti = false
    let executed = false
    try {
      const [rawMaze, rawTraps] = await redis.mGet([frozen, pending])
      const existing = parse<Maze>(rawMaze)
      if (existing) return existing
      // Ranked finishes withdraw displaced placements in the same transaction
      // that writes the score, so this key reflects the top three at freeze.
      const traps = parse<PendingTraps>(rawTraps)
      const maze = withTraps(
        base,
        traps?.placements.map(({trap}) => trap) ?? [],
      )
      await txn.multi()
      inMulti = true
      await txn.set(frozen, JSON.stringify(maze))
      if (traps) await txn.del(pending)
      const replies: unknown[] | null = await txn.exec()
      executed = true
      if (replies?.length && replies[0] != null) return maze
    } finally {
      if (!executed) {
        if (inMulti) await txn.discard().catch(() => {})
        else await txn.unwatch()
      }
    }
    if (attempt < 7) await delay(10 * (attempt + 1) + Math.random() * 25)
  }
  throw new RunError(503, 'The daily maze is opening. Try again.')
}

async function trapState(postId: T3, date: string, userId?: string) {
  const target = followingDate(date)
  if (!userId || target < FIRST_TRAP_DATE || date !== utcDate()) return
  const rank = await redis.zRank(leaderboardKey(postId), userId)
  if (rank == null || rank < 0 || rank >= TRAP_LIMIT) return
  const [rawTraps, frozen] = await redis.mGet([
    pendingTrapsKey(target),
    frozenMazeKey(target),
  ])
  const pending = parse<PendingTraps>(rawTraps)
  if (frozen || (pending && pending.postId !== postId) || date !== utcDate())
    return
  const placements = pending?.placements ?? []
  const access: TrapAccess = placements.some(row => row.userId === userId)
    ? 'placed'
    : 'available'
  return {target, placements, access}
}

export async function getTrapBoard(
  postId: T3,
  userId: string,
): Promise<TrapBoard> {
  const {date} = await getPuzzle(postId)
  const state = await trapState(postId, date, userId)
  if (!state)
    throw new RunError(
      403,
      'Today’s top three ranked runners can place a trap.',
    )
  const {target, placements, access} = state
  return {
    maze: withTraps(
      generateMaze(target, ELEMENTS_MAZE_VERSION),
      placements.map(({trap}) => trap),
    ),
    kinds: trapKinds(target),
    access,
  }
}

export async function placeTrap(
  postId: T3,
  player: Player,
  choice: TrapChoice,
): Promise<TrapBoard> {
  const {date} = await getPuzzle(postId)
  const target = followingDate(date)
  if (target < FIRST_TRAP_DATE || date !== utcDate())
    throw new RunError(409, 'Trap placement is closed for this maze.')
  const runs = leaderboardKey(postId)
  const pending = pendingTrapsKey(target)
  const frozen = frozenMazeKey(target)
  const base = generateMaze(target, ELEMENTS_MAZE_VERSION)
  const kinds = trapKinds(target)
  const trap = {...choice, name: player.name}

  for (let attempt = 0; attempt < 8; attempt++) {
    const txn = await redis.watch(runs, pending, frozen)
    let inMulti = false
    let executed = false
    try {
      const [[raw, snapshot], rank] = await Promise.all([
        redis.mGet([pending, frozen]),
        redis.zRank(runs, player.id),
      ])
      if (snapshot || date !== utcDate())
        throw new RunError(409, 'Trap placement is closed for this maze.')
      if (rank == null || rank < 0 || rank >= TRAP_LIMIT)
        throw new RunError(
          403,
          'Today’s top three ranked runners can place a trap.',
        )
      const state = parse<PendingTraps>(raw)
      const placements = state?.placements ?? []
      if (
        (state && state.postId !== postId) ||
        placements.length >= TRAP_LIMIT ||
        placements.some(row => row.userId === player.id)
      )
        throw new RunError(409, 'No placement is available for this runner.')
      const existing = placements.map(({trap}) => trap)
      const invalid = validateTrap(base, existing, trap)
      if (invalid) throw new RunError(422, invalid)

      await txn.multi()
      inMulti = true
      const next: PendingTraps = {
        postId,
        placements: [...placements, {userId: player.id, trap}],
      }
      await txn.set(pending, JSON.stringify(next))
      if (date !== utcDate())
        throw new RunError(409, 'Trap placement is closed for this maze.')
      const replies: unknown[] | null = await txn.exec()
      executed = true
      if (replies?.length && replies[0] != null)
        return {
          maze: withTraps(base, [...existing, trap]),
          kinds,
          access: 'placed',
        }
    } finally {
      if (!executed) {
        if (inMulti) await txn.discard().catch(() => {})
        else await txn.unwatch()
      }
    }
    if (attempt < 7) await delay(10 * (attempt + 1) + Math.random() * 25)
  }
  throw new RunError(503, 'Trap placement is busy. Try again.')
}

async function getRankedRun(postId: T3, userId: string) {
  return parse<Session>(await redis.get(playedKey(postId, userId)))
}

async function getReplay(postId: T3, userId: string) {
  return parse<Ghost>(await redis.get(replayKey(postId, userId)))
}

async function getLeader(postId: T3) {
  const [leader] = await redis.zRange(leaderboardKey(postId), 0, 0)
  return leader
}

function canShowDailyMaze(date: string, run: Session | null) {
  return date < utcDate() || Boolean(run?.result)
}

export async function getPreview(
  postId: T3,
  userId?: string,
): Promise<Preview> {
  const {date, version} = await getPuzzle(postId)
  const key = leaderboardKey(postId)
  const [total, best, run, dailyMaze, traps] = await Promise.all([
    redis.zCard(key),
    getLeader(postId),
    userId ? getRankedRun(postId, userId) : null,
    freezeDailyMaze({date, version}),
    trapState(postId, date, userId),
  ])
  const holder = best ? await getReplay(postId, best.member) : null
  const maze =
    userId && !canShowDailyMaze(date, run)
      ? generateMaze(date, version, 'preview')
      : dailyMaze
  return {
    date,
    name: maze.name,
    size: maze.size,
    version,
    maze,
    total,
    bestTimeMs: best?.score ?? null,
    ...(best && holder && {crown: {name: holder.name, timeMs: best.score}}),
    ...(dailyMaze.traps && {
      trapAuthors: dailyMaze.traps.map(({name}) => name),
    }),
    ...(traps && {trapAccess: traps.access}),
  }
}

async function getCommunity(
  postId: T3,
  userId?: string,
  includeCrown = true,
): Promise<Community> {
  const key = leaderboardKey(postId)
  const [total, leaders] = await Promise.all([
    redis.zCard(key),
    redis.zRange(key, 0, TOP_GHOSTS - 1),
  ])
  const rows = leaders.length
    ? await redis.mGet(leaders.map(({member}) => replayKey(postId, member)))
    : []
  const ghosts = rows.flatMap((row, fieldIndex): Ghost[] => {
    const ghost = parse<Ghost>(row)
    return ghost
      ? [
          {
            ...ghost,
            fieldIndex,
            self: leaders[fieldIndex]?.member === userId,
            ...(includeCrown && fieldIndex === 0 && {crown: true}),
          },
        ]
      : []
  })
  return {total, ghosts}
}

function withCurrentCrown(result: RunResult, holding: boolean): RunResult {
  const {crown, ...run} = result
  if (crown?.kind === 'taken') return result
  return holding ? {...run, crown: {kind: 'holding'}} : run
}

function dayNumber(date: string) {
  return Date.parse(date) / DAY_MS
}

async function countStreak(
  key: string,
  expected: number,
  allowYesterday = false,
) {
  let count = 0
  // Each batch covers a fixed span of dates, so the first gap ends the scan.
  const batch = 32
  for (;;) {
    const first = expected - batch + 1
    const days = await redis.zRange(key, first, expected, {by: 'score'})
    for (const {score} of days.reverse()) {
      if (allowYesterday && !count && score === expected - 1) expected--
      if (score !== expected) return count
      count++
      expected--
    }
    if (expected >= first) return count
  }
}

export async function getToday(
  postId: T3,
  user: Player | null,
): Promise<Today> {
  const {date, version} = await getPuzzle(postId)
  const {name, size} = mazeDay(date)
  const communityRequest = getCommunity(postId, user?.id)
  const [community, data, streak, dailyMaze, traps] = await Promise.all([
    communityRequest,
    user
      ? redis.mGet([playedKey(postId, user.id), replayKey(postId, user.id)])
      : [],
    user ? countStreak(streakKey(user.id), dayNumber(date), true) : 0,
    freezeDailyMaze({date, version}),
    trapState(postId, date, user?.id),
  ])
  const run = parse<Session>(data[0])
  const rankedResult = run?.result
    ? withCurrentCrown(
        run.result,
        community.ghosts.some(ghost => ghost.self && ghost.crown),
      )
    : null
  const rankedStatus: RankedStatus = rankedResult
    ? 'finished'
    : !user
      ? 'guest'
      : date !== utcDate()
        ? 'closed'
        : run
          ? 'spent'
          : 'available'
  const daily = {
    date,
    name,
    size,
    streak,
    rankedStatus,
    ...(version === ELEMENTS_MAZE_VERSION && {
      elementKinds: elementKinds(date),
    }),
    rankedResult,
    rankedReplay: rankedResult ? (parse<Ghost>(data[1])?.log ?? null) : null,
    ...(dailyMaze.traps && {
      trapAuthors: dailyMaze.traps.map(({name}) => name),
    }),
    ...(traps && {trapAccess: traps.access}),
  }
  if (!user) return {...daily, user, maze: dailyMaze, community}
  return {
    ...daily,
    user,
    maze: canShowDailyMaze(date, run) ? dailyMaze : null,
    community: {
      total: community.total,
      ghosts: community.ghosts.map(({log: _log, ...ghost}) => ghost),
    },
  }
}

export async function beginRun(
  postId: T3,
  player: Player,
  mode: Mode,
): Promise<StartedRun> {
  const {date, version} = await getPuzzle(postId)
  if (mode === 'ranked' && date !== utcDate()) {
    throw new RunError(409, 'Ranked runs are closed for this maze.')
  }
  const training = mode === 'practice' && date >= utcDate()
  const daily = training ? null : await freezeDailyMaze({date, version})
  const unsignedPractice = mode === 'practice' && !!daily?.traps
  const opponents =
    training || unsignedPractice
      ? []
      : (await getCommunity(postId, player.id, mode === 'ranked')).ghosts
  const attemptId = randomUUID()
  const maze = training
    ? generateMaze(date, ELEMENTS_MAZE_VERSION, attemptId)
    : daily && !unsignedPractice
      ? daily
      : generateMaze(date, version)
  const startedAt = Date.now()
  if (mode === 'ranked' && date !== utcDate(startedAt)) {
    throw new RunError(409, 'Ranked runs are closed for this maze.')
  }
  const run: Session = {
    id: attemptId,
    startedAt,
    opponents: opponents.map(({log: _log, ...ghost}) => ghost),
    ...(training && {training: true, trainingVersion: maze.version}),
  }
  const claimed = await redis.set(
    sessionKey(postId, player.id, {mode, attemptId}),
    JSON.stringify(run),
    {
      nx: true,
      ...(mode === 'practice' && {
        expiration: new Date(startedAt + SESSION_MS),
      }),
    },
  )
  if (!claimed)
    throw new RunError(409, 'Today’s ranked run has already started.')
  return {attemptId, maze, opponents, training}
}

async function pace(key: string, player: Player, mode: Mode, timeMs: number) {
  // The lexicographically first runner at this score (or slower) has a
  // zero-based rank equal to the number of strictly faster scores.
  const [total, next, own] = await Promise.all([
    redis.zCard(key),
    redis.zRange(key, timeMs, MAX_TIME_MS, {
      by: 'score',
      limit: {offset: 0, count: 1},
    }),
    mode === 'practice' ? redis.zScore(key, player.id) : undefined,
  ])
  const faster = next[0]
    ? ((await redis.zRank(key, next[0].member)) ?? total)
    : total
  const hasRankedScore = typeof own === 'number'
  return {
    rank: 1 + faster - Number(hasRankedScore && own < timeMs),
    total: total + Number(!hasRankedScore),
  }
}

async function finishCrown(
  postId: T3,
  player: Player,
  timeMs: number,
): Promise<CrownResult | undefined> {
  const leader = await getLeader(postId)
  if (!leader) return {kind: 'holding'}
  if (timeMs > leader.score) return
  // Redis orders tied members lexicographically. Only a faster time takes a crown.
  if (timeMs === leader.score)
    return player.id <= leader.member ? {kind: 'holding'} : undefined
  const holder = await getReplay(postId, leader.member)
  return holder && leader.member !== player.id
    ? {kind: 'taken', from: holder.name}
    : {kind: 'holding'}
}

async function displacedTrap(
  postId: T3,
  pending: string,
  userId: string,
  timeMs: number,
) {
  const state = parse<PendingTraps>(await redis.get(pending))
  if (state?.postId !== postId) return
  const cutoff = (
    await redis.zRange(leaderboardKey(postId), TRAP_LIMIT - 1, TRAP_LIMIT - 1)
  )[0]
  if (
    !cutoff ||
    timeMs > cutoff.score ||
    (timeMs === cutoff.score && userId >= cutoff.member)
  )
    return
  const placements = state.placements.filter(
    row => row.userId !== cutoff.member,
  )
  if (placements.length < state.placements.length) return {...state, placements}
}

export async function finishRun(
  postId: T3,
  player: Player,
  input: FinishInput,
): Promise<RunResult> {
  const receivedAt = Date.now()
  const {date, version} = await getPuzzle(postId)
  const session = sessionKey(postId, player.id, input)
  const replay = replayKey(postId, player.id)
  const runs = leaderboardKey(postId)
  const streak = streakKey(player.id)
  const ranked = input.mode === 'ranked'
  const target = followingDate(date)
  const pending =
    ranked && target >= FIRST_TRAP_DATE ? pendingTrapsKey(target) : null
  async function liveReceipt(result: RunResult) {
    const traps = ranked ? await trapState(postId, date, player.id) : undefined
    return traps ? {...result, trapAccess: traps.access} : result
  }

  // Check existing receipts first so a retry after an ambiguous response is safe.
  const initial = parse<Session>(await redis.get(session))
  if (initial?.id !== input.attemptId || initial.abandoned) {
    throw new RunError(409, 'This run is no longer active.')
  }
  if (initial.result) return liveReceipt(initial.result)
  if (receivedAt > initial.startedAt + SESSION_MS) {
    throw new RunError(409, 'This run has expired.')
  }

  const training = !ranked && initial.training === true
  const daily = training ? null : await freezeDailyMaze({date, version})
  const maze = training
    ? generateMaze(date, initial.trainingVersion ?? version, initial.id)
    : daily && (ranked || !daily.traps)
      ? daily
      : generateMaze(date, version)
  let replayed: ReturnType<typeof replayRun>
  try {
    replayed = replayRun(maze, input.log)
  } catch (error) {
    throw new RunError(
      422,
      error instanceof Error ? error.message : 'Invalid route log.',
    )
  }
  const {timeMs, elapsedMs, segments} = replayed
  if (receivedAt - initial.startedAt < COUNTDOWN_MS + elapsedMs) {
    throw new RunError(422, 'The replay is longer than the elapsed run.')
  }

  const day = dayNumber(date)
  const trapCost = costliestTrap(maze, segments)
  for (let attempt = 0; attempt < 8; attempt++) {
    const txn = await redis.watch(
      session,
      streak,
      ...(training ? [] : [runs]),
      ...(pending ? [pending] : []),
    )
    let inMulti = false
    let executed = false
    try {
      const [rawRun, rawRanked] = await redis.mGet(
        training ? [session] : [session, replay],
      )
      const run = parse<Session>(rawRun)
      if (run?.id !== input.attemptId || run.abandoned) {
        throw new RunError(409, 'This run is no longer active.')
      }
      if (run.result) return liveReceipt(run.result)

      const rankedTime = parse<Ghost>(rawRanked)?.timeMs
      // The watched leaderboard binds the crown and placement to this finish.
      const [placement, previousStreak, crown, remainingTraps] =
        await Promise.all([
          training
            ? {rank: 0, total: 0}
            : pace(runs, player, input.mode, timeMs),
          ranked
            ? countStreak(streak, day - 1)
            : countStreak(streak, day, true),
          ranked ? finishCrown(postId, player, timeMs) : undefined,
          pending
            ? displacedTrap(postId, pending, player.id, timeMs)
            : undefined,
        ])
      const result: RunResult = {
        attemptId: run.id,
        date,
        mode: input.mode,
        timeMs,
        ...(training && {training: true}),
        personalBest: rankedTime === undefined ? ranked : timeMs < rankedTime,
        ...placement,
        streak: previousStreak + Number(ranked),
        beaten: run.opponents.flatMap(({timeMs: opponentTime, ...label}) =>
          opponentTime > timeMs ? [label] : [],
        ),
        raced: run.opponents.length,
        ...(crown && {crown}),
        ...(trapCost && {trapCost}),
      }

      await txn.multi()
      inMulti = true
      const receipt = JSON.stringify({...run, result})
      if (ranked) {
        const stored: Ghost = {name: player.name, timeMs, log: input.log}
        await txn.mSet({[session]: receipt, [replay]: JSON.stringify(stored)})
        await txn.zAdd(runs, {member: player.id, score: timeMs})
        await txn.zAdd(streak, {member: date, score: day})
        if (pending && remainingTraps)
          await txn.set(pending, JSON.stringify(remainingTraps))
      } else {
        await txn.set(session, receipt, {
          expiration: new Date(receivedAt + SESSION_MS),
        })
      }
      const replies: unknown[] | null = await txn.exec()
      executed = true
      if (replies?.length && replies[0] != null) return liveReceipt(result)
    } finally {
      if (!executed) {
        if (inMulti) await txn.discard().catch(() => {})
        else await txn.unwatch()
      }
    }
    if (attempt < 7) await delay(10 * (attempt + 1) + Math.random() * 25)
  }
  throw new RunError(503, 'The leaderboard is busy. Retry saving your run.')
}

export async function abandonRun(postId: T3, userId: string, input: RunRef) {
  const key = sessionKey(postId, userId, input)
  const txn = await redis.watch(key)
  let inMulti = false
  let executed = false
  try {
    const run = parse<Session>(await redis.get(key))
    if (run?.id !== input.attemptId || run.abandoned || run.result) return
    await txn.multi()
    inMulti = true
    if (input.mode === 'ranked')
      await txn.set(key, JSON.stringify({...run, abandoned: true}))
    else await txn.del(key)
    const replies: unknown[] | null = await txn.exec()
    executed = true
    if (!replies?.length || replies[0] == null) {
      throw new RunError(409, 'This run has already changed.')
    }
  } finally {
    if (!executed) {
      if (inMulti) await txn.discard().catch(() => {})
      else await txn.unwatch()
    }
  }
}

export async function getRunResult(postId: T3, userId: string, input: RunRef) {
  const run = parse<Session>(await redis.get(sessionKey(postId, userId, input)))
  if (run?.id !== input.attemptId || !run.result) return
  if (input.mode !== 'ranked' || run.result.crown?.kind === 'taken')
    return run.result
  return withCurrentCrown(
    run.result,
    (await getLeader(postId))?.member === userId,
  )
}
