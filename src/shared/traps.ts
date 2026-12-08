import {elementKinds} from './elements.ts'
import {DIRECTIONS, directionBetween, move} from './grid.ts'
import {ELEMENTS_MAZE_VERSION, type Maze} from './maze.ts'
import {CELL_MS, type Segment} from './movement.ts'
import {fastestRoute, isRecoverable, minimumRouteInputs} from './routes.ts'

export const FIRST_TRAP_DATE = '2026-12-10'
export const TRAP_LIMIT = 3

export const TRAP_NAMES = {
  mud: 'mud',
  boost: 'boost',
  ice: 'ice',
  oneWay: 'one-way arrow',
  conveyor: 'conveyor',
  portal: 'portal pair',
} as const

export type TrapKind = keyof typeof TRAP_NAMES
export type TrapAccess = 'available' | 'placed'
export type TrapChoice = {kind: TrapKind; cells: number[]; direction?: number}
export type SignedTrap = TrapChoice & {name: string}
export type TrapCost = Pick<SignedTrap, 'name' | 'kind'> & {timeMs: number}
export type TrapBoard = {maze: Maze; kinds: TrapKind[]; access: TrapAccess}

export function trapKinds(date: string) {
  return elementKinds(date).filter((kind): kind is TrapKind =>
    Object.hasOwn(TRAP_NAMES, kind),
  )
}

export function trapCellAvailable(maze: Maze, cell: number) {
  return (
    Number.isInteger(cell) &&
    cell >= 0 &&
    cell < maze.passages.length &&
    cell !== maze.start &&
    cell !== maze.exit &&
    directionBetween(maze.size, maze.start, cell) === -1 &&
    directionBetween(maze.size, maze.exit, cell) === -1 &&
    !maze.elements?.[cell]
  )
}

export function nextPortalGroup(elements: Maze['elements']) {
  return (
    1 +
    Math.max(
      -1,
      ...Object.values(elements ?? {}).flatMap(tile =>
        tile.kind === 'portal' ? [tile.group] : [],
      ),
    )
  )
}

export function withTraps(base: Maze, traps: SignedTrap[]): Maze {
  if (!traps.length) return base
  const elements = {...base.elements}
  let group = nextPortalGroup(elements)
  for (const {
    kind,
    cells: [cell, other],
    direction,
  } of traps) {
    if (cell === undefined) continue
    if (kind === 'portal') {
      if (other === undefined) continue
      elements[cell] = {kind, to: other, group}
      elements[other] = {kind, to: cell, group}
      group++
    } else if (kind === 'oneWay' || kind === 'conveyor') {
      if (direction !== undefined) elements[cell] = {kind, direction}
    } else {
      elements[cell] = {kind}
    }
  }
  return {...base, elements, traps}
}

export function validateTrap(
  base: Maze,
  existing: SignedTrap[],
  trap: SignedTrap,
) {
  const {kind, cells, direction} = trap
  if (
    base.version !== ELEMENTS_MAZE_VERSION ||
    !trapKinds(base.date).includes(kind)
  )
    return 'Choose an element from tomorrow’s set.'
  if (
    cells.length !== (kind === 'portal' ? 2 : 1) ||
    new Set(cells).size !== cells.length
  )
    return kind === 'portal'
      ? 'Choose two different cells for the portal pair.'
      : 'Choose one cell.'
  const current = withTraps(base, existing)
  if (!cells.every(cell => trapCellAvailable(current, cell)))
    return 'Choose empty cells away from the start and exit.'
  if (kind === 'oneWay' || kind === 'conveyor') {
    const [cell] = cells
    if (
      cell === undefined ||
      direction === undefined ||
      !Number.isInteger(direction) ||
      !DIRECTIONS[direction] ||
      move(base, cell, direction) < 0 ||
      (kind === 'oneWay' && move(base, cell, (direction + 2) % 4) < 0)
    )
      return kind === 'oneWay'
        ? 'Point the arrow along a straight passage.'
        : 'Point the conveyor into an open passage.'
  }

  const original = fastestRoute(base)
  if (!original) return 'This maze has no finishing route.'
  const limit = Math.min(750, Math.floor(original.timeMs / 5))
  // A later leaderboard finish may withdraw any of the other traps.
  for (let mask = 0; mask < 1 << existing.length; mask++) {
    const remaining = existing.filter((_, index) => mask & (1 << index))
    const maze = withTraps(base, [...remaining, trap])
    const fastest = fastestRoute(maze)
    if (!fastest || !isRecoverable(maze))
      return 'That placement would block a route or leave a runner stuck.'
    if (Math.abs(fastest.timeMs - original.timeMs) > limit)
      return 'That placement changes the fastest time too much.'
    if (fastest.turns.length < minimumRouteInputs(maze.size))
      return 'That placement skips too many turns.'
  }
}

export function costliestTrap(
  maze: Maze,
  segments: Segment[],
): TrapCost | undefined {
  if (!maze.traps?.length) return
  const visits = new Map<number, number>()
  for (const {path, arrivals} of segments) {
    for (const [index, cell] of path.entries()) {
      if (index && arrivals?.[index - 1]?.effect !== 'portal')
        visits.set(cell, (visits.get(cell) ?? 0) + 1)
    }
  }
  let cost: TrapCost | undefined
  let fastest: ReturnType<typeof fastestRoute> | undefined
  for (const trap of maze.traps) {
    const count = trap.cells.reduce(
      (sum, cell) => sum + (visits.get(cell) ?? 0),
      0,
    )
    const {name, kind} = trap
    if (!count || kind === 'boost') continue
    let timeMs = count * CELL_MS
    if (kind !== 'mud') {
      // Estimate a crossed movement trap by the best-score change without it.
      fastest ??= fastestRoute(maze)
      const elements = {...maze.elements}
      for (const cell of trap.cells) delete elements[cell]
      const without = fastestRoute({...maze, elements})
      timeMs = fastest && without ? fastest.timeMs - without.timeMs : 0
    }
    if (timeMs > (cost?.timeMs ?? 0)) cost = {name, kind, timeMs}
  }
  return cost
}
