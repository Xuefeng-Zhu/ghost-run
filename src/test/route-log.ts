import assert from 'node:assert/strict'
import type {Maze} from '../shared/maze.ts'
import {encodeLog} from '../shared/replay.ts'
import {fastestRoute} from '../shared/routes.ts'

export function routeLog(maze: Maze, pause = 0) {
  const route = fastestRoute(maze)
  assert.ok(route, 'Maze must have a finishable route')
  const log = encodeLog(
    route.turns.map(({direction, segment}, index) => ({
      at: segment.at + (index + 1) * pause,
      direction,
    })),
  )
  return {
    log,
    timeMs: route.timeMs + route.turns.length * pause,
    elapsedMs: route.elapsedMs + route.turns.length * pause,
  }
}
