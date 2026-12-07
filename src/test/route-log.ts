import assert from 'node:assert/strict'
import {directionBetween, type Maze, solveMaze} from '../shared/maze.ts'
import {
  encodeLog,
  type Input,
  moveDuration,
  traceMove,
} from '../shared/replay.ts'

export function routeLog(maze: Maze, pause = 0) {
  const route = solveMaze(maze)
  const inputs: Input[] = []
  let index = 0
  let timeMs = 0
  while (index < route.length - 1) {
    const from = route[index]
    const to = route[index + 1]
    assert.ok(from !== undefined && to !== undefined)
    const direction = directionBetween(maze.size, from, to)
    const step = traceMove(maze, from, direction)
    assert.ok(step)
    assert.deepEqual(step.path, route.slice(index, index + step.path.length))
    timeMs += pause
    inputs.push({at: timeMs, direction})
    timeMs += moveDuration(maze, step.path)
    index += step.path.length - 1
  }
  return {log: encodeLog(inputs), timeMs}
}
