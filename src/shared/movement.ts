import {ORB_BONUS_MS} from './elements.ts'
import {directionBetween, exits, move, traceCorridor} from './grid.ts'
import type {Maze, Path} from './maze.ts'

export type Runner = {cell: number; key: boolean; orbs: number}
export type Arrival = {at: number; effect?: 'portal' | 'orb' | 'key'}
export type Segment = {
  at: number
  end: number
  path: Path
  arrivals?: Arrival[]
}

export const startRunner = (maze: Maze): Runner => ({
  cell: maze.start,
  key: false,
  orbs: 0,
})

export const CELL_MS = 66

export function orbBonus(orbs: number) {
  return ORB_BONUS_MS * ((orbs & 1) + ((orbs >> 1) & 1) + ((orbs >> 2) & 1))
}

function cross(maze: Maze, from: number, direction: number, key: boolean) {
  const to = move(maze, from, direction)
  if (to < 0) return -1
  const start = maze.elements?.[from]
  const finish = maze.elements?.[to]
  if (
    (start?.kind === 'oneWay' && start.direction !== direction) ||
    (finish?.kind === 'oneWay' && finish.direction !== direction) ||
    (finish?.kind === 'gate' && !key)
  )
    return -1
  return to
}

export function advance(
  maze: Maze,
  runner: Runner,
  direction: number,
  at: number,
) {
  if (!maze.elements) {
    const glide = traceCorridor(maze, runner.cell, direction)
    if (!glide) return null
    const duration = (glide.path.length - 1) * CELL_MS
    return {
      runner: {...runner, cell: glide.destination},
      segment: {
        at,
        end:
          at +
          (maze.version === undefined ? Math.min(520, duration) : duration),
        path: glide.path,
      } satisfies Segment,
    }
  }

  const {elements} = maze
  let {cell: previous, key, orbs} = runner
  let cell = cross(maze, previous, direction, key)
  if (cell < 0) return null
  const path: Path = [previous, cell]
  const arrivals: Arrival[] = []
  let end = at
  let ice = false
  let stop = false
  let pushed = false
  const visited = new Set([previous])

  while (true) {
    const tile = elements[cell]
    let effect: Arrival['effect']
    end +=
      tile?.kind === 'mud' ? 2 * CELL_MS : tile?.kind === 'boost' ? 40 : CELL_MS
    if (tile?.kind === 'key' && !key) {
      key = true
      effect = 'key'
    } else if (tile?.kind === 'orb' && !(orbs & tile.bit)) {
      orbs |= tile.bit
      effect = 'orb'
    }
    arrivals.push({at: end, effect})
    if (tile?.kind === 'portal') {
      cell = tile.to
      path.push(cell)
      end += 80
      arrivals.push({at: end, effect: 'portal'})
      break
    }
    if (cell === maze.exit || cell === maze.start || visited.has(cell)) break
    visited.add(cell)

    const back = directionBetween(maze.size, cell, previous)
    const options = exits(maze, cell).filter(
      option => option !== back && cross(maze, cell, option, key) >= 0,
    )
    const [onward] = options
    let next = -1
    if (!stop) {
      ice ||= tile?.kind === 'ice'
      if (options.length === 1 && onward !== undefined) {
        next = cross(maze, cell, onward, key)
      } else if (ice && options.length > 1) {
        next = cross(maze, cell, direction, key)
        stop = next >= 0
      }
    }
    if (next < 0 && tile?.kind === 'conveyor' && !pushed) {
      next = cross(maze, cell, tile.direction, key)
      pushed = next >= 0
      stop = next >= 0
    }
    if (next < 0) break
    direction = directionBetween(maze.size, cell, next)
    previous = cell
    cell = next
    path.push(cell)
  }

  return {runner: {cell, key, orbs}, segment: {at, end, path, arrivals}}
}
