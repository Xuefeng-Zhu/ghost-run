import {elementPlan, type Tile} from './elements.ts'
import {
  DIRECTIONS,
  directionBetween,
  exits,
  move,
  neighbor,
  traceCorridor,
} from './grid.ts'
import type {Maze} from './maze.ts'
import {fastestRoute, isRecoverable, minimumRouteInputs} from './routes.ts'

type Branch = {cell: number; anchor: number; depth: number}
type Shortcut = Branch & {target: number; direction: number; saved: number}

function sideBranches(maze: Maze, route: number[]) {
  const seen = new Set(route)
  const branches = route.map((cell, anchor) => ({cell, anchor, depth: 0}))
  for (const {cell, anchor, depth} of branches) {
    for (const direction of exits(maze, cell)) {
      const next = move(maze, cell, direction)
      if (seen.has(next)) continue
      seen.add(next)
      branches.push({cell: next, anchor, depth: depth + 1})
    }
  }
  return branches.filter(
    ({anchor, depth}) => depth > 0 && anchor > 0 && anchor < route.length - 1,
  )
}

function shortcuts(maze: Maze, route: number[], branches: Branch[]) {
  const alongRoute = new Map(route.map((cell, index) => [cell, index]))
  const options: Shortcut[] = []
  for (const branch of branches) {
    const {cell, anchor, depth} = branch
    const [back, other] = exits(maze, cell)
    if (back === undefined || other !== undefined || depth > 8) continue
    for (const direction of DIRECTIONS.keys()) {
      if (direction === back) continue
      const target = neighbor(maze.size, cell, direction)
      const ahead = alongRoute.get(target)
      if (ahead === undefined || ahead === route.length - 1) continue
      const saved = ahead - anchor - depth - 1
      if (saved >= 4) options.push({...branch, target, direction, saved})
    }
  }
  return options
}

export function placeElements(
  base: Maze,
  route: number[],
  random: () => number,
) {
  const plan = elementPlan(base.date)
  const elements: Record<number, Tile> = {}
  const maze = {...base, passages: [...base.passages], elements}
  const branches = sideBranches(base, route)
  const options = shortcuts(base, route, branches)
  const reserved = new Set<number>()
  const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)]

  function addShortcut(
    {cell, target, direction, anchor}: Shortcut,
    tile: Tile,
  ) {
    elements[cell] = tile
    reserved.add(anchor)
    maze.passages[cell] = (maze.passages[cell] ?? 0) | (1 << direction)
    maze.passages[target] =
      (maze.passages[target] ?? 0) | (1 << ((direction + 2) % 4))
  }

  if (plan.tiles.lock) {
    const gate = pick(
      options
        .filter(option => option.saved >= 8 && option.anchor > 2)
        .sort((a, b) => b.saved - a.saved)
        .slice(0, 5),
    )
    if (!gate) return null
    const key = pick(
      branches.filter(({anchor, depth}) => anchor < gate.anchor && depth <= 2),
    )
    if (!key) return null
    elements[key.cell] = {kind: 'key'}
    reserved.add(key.anchor)
    addShortcut(gate, {kind: 'gate'})
  }

  for (let count = 0; count < (plan.tiles.oneWay ?? 0); count++) {
    const shortcut = pick(
      options.filter(
        ({cell, anchor, direction}) =>
          !reserved.has(anchor) && move(base, cell, (direction + 2) % 4) >= 0,
      ),
    )
    if (!shortcut) return null
    addShortcut(shortcut, {kind: 'oneWay', direction: shortcut.direction})
  }

  let portalApproach: number[] = []
  for (const [group, size] of plan.portals.entries()) {
    const pads: number[] = []
    // Put the first link across a long stretch of the route. Later links
    // offer smaller shortcuts from other branches.
    const positions =
      group === 0
        ? size === 3
          ? [0.24, 0.5, 0.78]
          : [0.25, 0.76]
        : size === 3
          ? [0.33, 0.58, 0.87]
          : [0.38, 0.7]
    for (const [index, position] of positions.entries()) {
      const target = (position + (random() - 0.5) * 0.15) * (route.length - 1)
      const pad = branches
        .filter(({anchor, depth}) => !reserved.has(anchor) && depth <= 2)
        .sort(
          (a, b) =>
            Math.abs(a.anchor - target) - Math.abs(b.anchor - target) ||
            a.depth - b.depth,
        )[0]
      if (!pad) return null
      reserved.add(pad.anchor)
      pads.push(pad.cell)
      if (group === 0 && index === positions.length - 1)
        portalApproach = route
          .slice(pad.anchor, pad.anchor + 4)
          .filter(cell => cell !== maze.exit)
    }
    if (pads.length === 3 && random() < 0.5) pads.reverse()
    for (const [index, cell] of pads.entries()) {
      const to = pads[(index + 1) % pads.length]
      if (to === undefined) return null
      elements[cell] = {kind: 'portal', to, group}
    }
  }

  for (let count = 0; count < (plan.tiles.orb ?? 0); count++) {
    const pockets = branches.filter(({cell, anchor, depth}) => {
      if (reserved.has(anchor) || depth !== (count % 2 === 0 ? 2 : 3))
        return false
      const junction = route[anchor]
      if (junction === undefined || exits(base, cell).length !== 1) return false
      return exits(base, junction).some(
        direction =>
          traceCorridor(base, junction, direction)?.destination === cell,
      )
    })
    const orb = pick(pockets)
    if (!orb) return null
    elements[orb.cell] = {kind: 'orb', bit: 1 << count}
    reserved.add(orb.anchor)
  }

  const middle = route.slice(2, -2)
  for (const kind of ['ice', 'conveyor'] as const) {
    for (let count = 0; count < (plan.tiles[kind] ?? 0); count++) {
      const cell = pick(
        middle.filter(cell => {
          if (elements[cell] || exits(base, cell).length < 3) return false
          const index = route.indexOf(cell)
          const before = route[index - 1] ?? -1
          const after = route[index + 1] ?? -1
          return (
            kind === 'conveyor' ||
            directionBetween(maze.size, before, cell) ===
              directionBetween(maze.size, cell, after)
          )
        }),
      )
      if (cell === undefined) return null
      const after = route[route.indexOf(cell) + 1] ?? -1
      elements[cell] =
        kind === 'ice'
          ? {kind}
          : {kind, direction: directionBetween(maze.size, cell, after)}
    }
  }

  // Mix on-route terrain with branch tiles so there is a reason to try a
  // shortcut. Spread the placements out and keep portal pads distinct.
  for (const kind of ['mud', 'boost'] as const) {
    for (let count = 0; count < (plan.tiles[kind] ?? 0); count++) {
      const sites =
        kind === 'mud' &&
        count === 0 &&
        portalApproach.some(cell => !elements[cell])
          ? portalApproach
          : count % 3 === 2
            ? branches.map(({cell}) => cell)
            : middle
      const cell = pick(
        sites.filter(
          cell =>
            !elements[cell] &&
            exits(base, cell).every(
              direction => elements[move(base, cell, direction)]?.kind !== kind,
            ),
        ),
      )
      if (cell === undefined) return null
      elements[cell] = {kind}
    }
  }

  if (!isRecoverable(maze)) return null
  // Require at least one positive effect or shortcut on the fastest route.
  // Mud and ice can also make an otherwise direct corridor worth avoiding.
  const best = fastestRoute(maze)
  if (!best || best.turns.length < minimumRouteInputs(maze.size)) return null
  return best.turns.some(
    ({segment}) =>
      segment.arrivals?.some(
        ({effect}) => effect === 'portal' || effect === 'orb',
      ) ||
      segment.path.some(cell => {
        const kind = elements[cell]?.kind
        return kind === 'boost' || kind === 'gate' || kind === 'oneWay'
      }),
  )
    ? maze
    : null
}
