import assert from 'node:assert/strict'
import {test} from 'node:test'
import {dailyQuirk, quirkDirection} from './quirks.ts'

test('daily quirks start on December 9 and recur on only three UTC weekdays', () => {
  for (const date of ['2026-12-04', '2026-12-06', '2026-12-07', '2026-12-08'])
    assert.equal(dailyQuirk(date), undefined)

  const start = Date.parse('2026-12-09')
  const rotation = [
    undefined,
    undefined,
    'fog',
    undefined,
    'lightsOut',
    'mirror',
    undefined,
  ]
  for (let day = 0; day < 14; day++) {
    const date = new Date(start + day * 86_400_000).toISOString().slice(0, 10)
    assert.equal(dailyQuirk(date)?.kind, rotation[day % rotation.length], date)
  }
})

test('only Mirror swaps horizontal input and points the hint back to that input', () => {
  const directions = [0, 1, 2, 3]
  const mirror = dailyQuirk('2026-12-14')
  const movements = directions.map(direction =>
    quirkDirection(direction, mirror),
  )
  assert.deepEqual(movements, [0, 3, 2, 1])
  assert.deepEqual(
    movements.map(direction => quirkDirection(direction, mirror)),
    directions,
  )
  for (const date of ['2026-12-07', '2026-12-09', '2026-12-11', '2026-12-13']) {
    assert.deepEqual(
      directions.map(direction => quirkDirection(direction, dailyQuirk(date))),
      directions,
    )
  }
})
