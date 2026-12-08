import type {ElementKind} from './elements.ts'
import type {Maze} from './maze.ts'
import {TRAP_NAMES, type TrapAccess, type TrapCost} from './traps.ts'

export const Endpoint = {
  Preview: '/api/preview',
  Today: '/api/today',
  Start: '/api/runs/start',
  Finish: '/api/runs/finish',
  Leave: '/api/runs/leave',
  Share: '/api/runs/share',
  CommunityJoin: '/api/community/join',
  Traps: '/api/traps',
  Next: '/api/next',
  OnAppInstall: '/internal/on/app/install',
  OnMenuNewPost: '/internal/on/menu/new-post',
  OnDailyPost: '/internal/scheduler/daily-post',
} as const

export const DAY_MS = 86_400_000
export const FIRST_RUN_MESSAGE =
  'Set the first time today — your ghost will haunt everyone else.'
export const utcDate = (now = Date.now()) =>
  new Date(now).toISOString().slice(0, 10)

export type Player = {id: string; name: string}
export type Mode = 'ranked' | 'practice'
export type RankedStatus =
  | 'available'
  | 'spent'
  | 'finished'
  | 'closed'
  | 'guest'

export type GhostLabel = {
  name: string
  personal?: boolean
  self?: boolean
  fieldIndex?: number
  crown?: true
}
export type Standing = GhostLabel & {timeMs: number}
export type Ghost = Standing & {log: string}
export type CrownHolder = Pick<Standing, 'name' | 'timeMs'>
export type CrownResult = {kind: 'holding'} | {kind: 'taken'; from: string}
export type Community<T = Ghost> = {total: number; ghosts: T[]}
export type RunResult = {
  attemptId: string
  date: string
  mode: Mode
  training?: true
  timeMs: number
  personalBest: boolean
  rank: number
  total: number
  streak: number
  beaten: GhostLabel[]
  raced: number
  crown?: CrownResult
  trapCost?: TrapCost
  trapAccess?: TrapAccess
}
export type Today = Pick<Maze, 'name' | 'size'> & {
  date: string
  streak: number
  rankedStatus: RankedStatus
  elementKinds?: ElementKind[]
  trapAuthors?: string[]
  trapAccess?: TrapAccess
  rankedResult: RunResult | null
  rankedReplay: string | null
} & (
    | {user: null; maze: Maze; community: Community}
    | {user: Player; maze: Maze | null; community: Community<Standing>}
  )
export type Preview = {
  date: string
  name: string
  size: number
  version: number
  maze: Maze
  total: number
  bestTimeMs: number | null
  crown?: CrownHolder
  trapAuthors?: string[]
  trapAccess?: TrapAccess
}
export type StartedRun = {
  attemptId: string
  maze: Maze
  opponents: Ghost[]
  training: boolean
}
export type RunRef = {attemptId: string; mode: Mode}
export type FinishInput = RunRef & {log: string}
export type ShareResponse = {status: 'posted' | 'copy'}
export type CommunityJoinStatus = {subreddit: string | null; joined: boolean}
export type NextPost = {url: string | null}

export function timeText(ms: number) {
  return (Math.floor(ms / 10) / 100).toFixed(2)
}

export function ghostResultLine(result: RunResult) {
  return result.raced
    ? `${result.beaten.length} of ${result.raced} ghosts beaten`
    : 'Solo run'
}

export function crownHolderLine({name, timeMs}: CrownHolder) {
  return `u/${name} holds the crown · ${timeText(timeMs)}s`
}

export function crownResultLine(result: RunResult) {
  if (result.mode !== 'ranked' || !result.crown) return ''
  return result.crown.kind === 'taken'
    ? `Took the crown from u/${result.crown.from}`
    : 'Holding the crown'
}

export function trapAuthorsLine(authors: string[] | undefined, date: string) {
  if (!authors?.length) return ''
  return `${date === utcDate() ? "Today's traps" : 'Traps'} by ${authors.map(name => `u/${name}`).join(', ')}`
}

export function trapCostLine({trapCost}: RunResult) {
  if (!trapCost) return ''
  const {kind, name, timeMs} = trapCost
  const seconds = (timeMs / 1000).toFixed(timeMs < 100 ? 2 : 1)
  return `u/${name}'s ${TRAP_NAMES[kind]} cost you ${seconds}s`
}

export function resultShareText(result: RunResult) {
  const title = `Ghost Run · ${result.date}`
  const pace = result.mode === 'ranked' ? 'Rank' : 'Practice pace'
  const time = `${timeText(result.timeMs)}s`
  const score = result.rank
    ? `${time} · ${pace} #${result.rank}/${result.total}`
    : `${time} · ${result.training ? 'Training maze' : 'Maze tour'}`
  const streak = `${result.streak}-day streak`
  const ghosts =
    '👻'.repeat(result.beaten.length) +
    '▫️'.repeat(result.raced - result.beaten.length)
  const field = ghostResultLine(result)
  const richField = `${ghosts ? `${ghosts} ` : ''}${field}`
  const crown = crownResultLine(result)
  const crownLines = crown ? [`👑 ${crown}`] : []
  return {
    rich: [
      `◆ ${title}`,
      `⏱️ ${score}`,
      result.rank ? `${richField} · ✦ ${streak}` : richField,
      ...crownLines,
    ].join('\n'),
    plain: [
      title,
      score,
      result.rank ? `${field} · ${streak}` : field,
      ...crownLines,
    ].join('\n'),
  }
}
