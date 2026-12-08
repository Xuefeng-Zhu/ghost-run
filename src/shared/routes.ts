import {DIRECTIONS} from './grid.ts'
import type {Maze} from './maze.ts'
import {
  advance,
  orbBonus,
  type Runner,
  type Segment,
  startRunner,
} from './movement.ts'

type RouteNode = {
  runner: Runner
  elapsedMs: number
  inputs: number
  turn?: {direction: number; segment: Segment; previous: RouteNode}
}

export const minimumRouteInputs = (size: number) => Math.floor((size * 2) / 3)

function stateId({cell, key, orbs}: Runner) {
  return cell * 16 + Number(key) * 8 + orbs
}

function byElapsed(a: RouteNode, b: RouteNode) {
  return a.elapsedMs - b.elapsedMs || a.inputs - b.inputs
}

function byScore(a: RouteNode, b: RouteNode) {
  return (
    a.elapsedMs -
      orbBonus(a.runner.orbs) -
      b.elapsedMs +
      orbBonus(b.runner.orbs) || a.inputs - b.inputs
  )
}

// Dijkstra over stops and pickups. For the same state, reaching it earlier
// always wins. At the exit, compare scores across all reachable pickup states.
export function fastestRoute(maze: Maze) {
  const start: RouteNode = {runner: startRunner(maze), elapsedMs: 0, inputs: 0}
  const pending = [start]
  const reached = new Map([[stateId(start.runner), start]])
  let finish: RouteNode | undefined

  while (pending.length) {
    let first = 0
    for (const [index, candidate] of pending.entries()) {
      const earliest = pending[first]
      if (earliest && byElapsed(candidate, earliest) < 0) first = index
    }
    const [node] = pending.splice(first, 1)
    if (!node || reached.get(stateId(node.runner)) !== node) continue
    if (
      finish &&
      node.elapsedMs - orbBonus(7) >
        finish.elapsedMs - orbBonus(finish.runner.orbs)
    )
      break
    if (node.runner.cell === maze.exit) {
      if (!finish || byScore(node, finish) < 0) finish = node
      continue
    }

    for (const direction of DIRECTIONS.keys()) {
      const glide = advance(maze, node.runner, direction, node.elapsedMs)
      if (!glide) continue
      const {runner, segment} = glide
      const next = {
        runner,
        elapsedMs: segment.end,
        inputs: node.inputs + 1,
        turn: {direction, segment, previous: node},
      }
      const id = stateId(runner)
      const previous = reached.get(id)
      if (previous && byElapsed(previous, next) <= 0) continue
      reached.set(id, next)
      pending.push(next)
    }
  }

  if (!finish) return null
  const turns: NonNullable<RouteNode['turn']>[] = []
  for (let turn = finish.turn; turn; turn = turn.previous.turn) turns.push(turn)
  return {
    elapsedMs: finish.elapsedMs,
    timeMs: Math.max(0, finish.elapsedMs - orbBonus(finish.runner.orbs)),
    turns: turns
      .reverse()
      .map(({direction, segment}) => ({direction, segment})),
  }
}

// A wrong turn must still leave an exit route. Orbs can be ignored here
// because collecting them changes the score but never changes legal moves.
export function isRecoverable(maze: Maze) {
  const id = ({cell, key}: Runner) => cell * 2 + Number(key)
  const start = startRunner(maze)
  const pending = [start]
  const previous = new Map<number, number[]>([[id(start), []]])
  const finishes = new Set<number>()
  const cells = new Set<number>()

  for (const runner of pending) {
    if (runner.cell === maze.exit) {
      finishes.add(id(runner))
      continue
    }
    for (const direction of DIRECTIONS.keys()) {
      const glide = advance(maze, runner, direction, 0)
      if (!glide) continue
      for (const cell of glide.segment.path) cells.add(cell)
      const nextId = id(glide.runner)
      const parents = previous.get(nextId)
      if (parents) {
        parents.push(id(runner))
      } else {
        previous.set(nextId, [id(runner)])
        pending.push(glide.runner)
      }
    }
  }

  for (const finish of finishes) {
    for (const parent of previous.get(finish) ?? []) finishes.add(parent)
  }

  return (
    finishes.size === previous.size &&
    Object.keys(maze.elements ?? {}).every(cell => cells.has(Number(cell)))
  )
}
