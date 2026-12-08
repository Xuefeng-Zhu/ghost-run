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
import {ELEMENTS_MAZE_VERSION, generateMaze, mazeDay} from '../shared/maze.ts'
import {COUNTDOWN_MS, MAX_TIME_MS, replayRun} from '../shared/replay.ts'

export type Puzzle = {date: string; version: number}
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
  const [total, best, run] = await Promise.all([
    redis.zCard(key),
    getLeader(postId),
    userId ? getRankedRun(postId, userId) : null,
  ])
  const holder = best ? await getReplay(postId, best.member) : null
  const maze = generateMaze(
    date,
    version,
    userId && !canShowDailyMaze(date, run) ? 'preview' : undefined,
  )
  return {
    date,
    name: maze.name,
    size: maze.size,
    version,
    maze,
    total,
    bestTimeMs: best?.score ?? null,
    ...(best && holder && {crown: {name: holder.name, timeMs: best.score}}),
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
  const [community, data, streak] = await Promise.all([
    communityRequest,
    user
      ? redis.mGet([playedKey(postId, user.id), replayKey(postId, user.id)])
      : [],
    user ? countStreak(streakKey(user.id), dayNumber(date), true) : 0,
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
  }
  if (!user)
    return {...daily, user, maze: generateMaze(date, version), community}
  return {
    ...daily,
    user,
    maze: canShowDailyMaze(date, run) ? generateMaze(date, version) : null,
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
  const opponents = training
    ? []
    : (await getCommunity(postId, player.id, mode === 'ranked')).ghosts
  const attemptId = randomUUID()
  const maze = training
    ? generateMaze(date, ELEMENTS_MAZE_VERSION, attemptId)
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

  // Check existing receipts first so a retry after an ambiguous response is safe.
  const initial = parse<Session>(await redis.get(session))
  if (initial?.id !== input.attemptId || initial.abandoned) {
    throw new RunError(409, 'This run is no longer active.')
  }
  if (initial.result) return initial.result
  if (receivedAt > initial.startedAt + SESSION_MS) {
    throw new RunError(409, 'This run has expired.')
  }

  const training = !ranked && initial.training === true
  let timeMs: number
  let elapsedMs: number
  try {
    const maze = training
      ? generateMaze(date, initial.trainingVersion ?? version, initial.id)
      : generateMaze(date, version)
    const replay = replayRun(maze, input.log)
    timeMs = replay.timeMs
    elapsedMs = replay.elapsedMs
  } catch (error) {
    throw new RunError(
      422,
      error instanceof Error ? error.message : 'Invalid route log.',
    )
  }
  if (receivedAt - initial.startedAt < COUNTDOWN_MS + elapsedMs) {
    throw new RunError(422, 'The replay is longer than the elapsed run.')
  }

  const day = dayNumber(date)
  for (let attempt = 0; attempt < 8; attempt++) {
    const txn = await redis.watch(session, streak, ...(training ? [] : [runs]))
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
      if (run.result) return run.result

      const rankedTime = parse<Ghost>(rawRanked)?.timeMs
      // The watched leaderboard binds the crown and placement to this finish.
      const [placement, previousStreak, crown] = await Promise.all([
        training ? {rank: 0, total: 0} : pace(runs, player, input.mode, timeMs),
        ranked ? countStreak(streak, day - 1) : countStreak(streak, day, true),
        ranked ? finishCrown(postId, player, timeMs) : undefined,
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
      }

      await txn.multi()
      inMulti = true
      const receipt = JSON.stringify({...run, result})
      if (ranked) {
        const stored: Ghost = {name: player.name, timeMs, log: input.log}
        await txn.mSet({[session]: receipt, [replay]: JSON.stringify(stored)})
        await txn.zAdd(runs, {member: player.id, score: timeMs})
        await txn.zAdd(streak, {member: date, score: day})
      } else {
        await txn.set(session, receipt, {
          expiration: new Date(receivedAt + SESSION_MS),
        })
      }
      const replies: unknown[] | null = await txn.exec()
      executed = true
      if (replies?.length && replies[0] != null) return result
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
