import type {Maze} from './maze.ts'
import {advance, orbBonus, type Segment, startRunner} from './movement.ts'

export type {Segment} from './movement.ts'

export type Input = {at: number; direction: number}

export const COUNTDOWN = [1000, 1000, 1000, 420] as const
export const COUNTDOWN_MS = COUNTDOWN.reduce<number>(
  (total, duration) => total + duration,
  0,
)
export const MAX_LOG_LENGTH = 50_000
export const MAX_TIME_MS = 60 * 60 * 1000

export function segmentArrival(segment: Segment, index: number) {
  const {at, end, path, arrivals} = segment
  if (index === 0) return at
  return (
    arrivals?.[index - 1]?.at ?? at + ((end - at) / (path.length - 1)) * index
  )
}

// Preserve replay timing while easing into and out of each glide.
export function segmentProgress(segment: Segment, time: number) {
  const {at, end, path, arrivals} = segment
  const last = path.length - 1
  if (time <= at) return 0
  if (time >= end) return last
  const next = arrivals?.findIndex(arrival => arrival.at > time)
  if (next !== undefined && next >= 0 && arrivals?.[next]?.effect === 'portal')
    return next
  const progress =
    next === undefined || next < 0
      ? ((time - at) / (end - at)) * last
      : next +
        (time - segmentArrival(segment, next)) /
          (segmentArrival(segment, next + 1) - segmentArrival(segment, next))
  const cell = Math.floor(progress)
  if (cell === last || (cell > 0 && cell < last - 1)) return progress
  const fraction = progress - cell
  const eased = fraction * fraction * (3 - 2 * fraction)
  return cell + fraction * 0.62 + eased * 0.38
}

// Each base-36 integer packs the delta from the previous input and a two-bit direction.
export function encodeLog(actions: Input[]) {
  let previous = 0
  return actions
    .map(({at, direction}) => {
      const packed = (at - previous) * 4 + direction
      previous = at
      return packed.toString(36)
    })
    .join('.')
}

export function replayRun(maze: Maze, log: unknown) {
  if (
    typeof log !== 'string' ||
    log.length > MAX_LOG_LENGTH ||
    !/^[0-9a-z]{1,5}(?:\.[0-9a-z]{1,5})*$/.test(log)
  ) {
    throw new Error('Invalid route log.')
  }

  let at = 0
  let elapsedMs = 0
  let runner = startRunner(maze)
  const segments = log.split('.').map(value => {
    const packed = parseInt(value, 36)
    at += Math.floor(packed / 4)
    if (
      !Number.isSafeInteger(at) ||
      at < elapsedMs ||
      at > MAX_TIME_MS ||
      runner.cell === maze.exit
    ) {
      throw new Error('Invalid move timing.')
    }

    const glide = advance(maze, runner, packed % 4, at)
    if (!glide) throw new Error('A replay move hits a wall.')
    runner = glide.runner
    elapsedMs = glide.segment.end
    return glide.segment
  })

  if (elapsedMs > MAX_TIME_MS) throw new Error('Run timed out.')
  if (runner.cell !== maze.exit)
    throw new Error('The route does not reach the exit.')
  const timeMs = Math.max(0, elapsedMs - orbBonus(runner.orbs))
  return {segments, timeMs, elapsedMs}
}
