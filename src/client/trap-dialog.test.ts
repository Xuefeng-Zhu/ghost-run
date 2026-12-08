import assert from 'node:assert/strict'
import {test} from 'node:test'
import {nextTrapOptionIndex} from './trap-dialog.ts'

test('trap picker arrows advance and wrap in option order', () => {
  for (const key of ['ArrowRight', 'ArrowDown']) {
    assert.equal(nextTrapOptionIndex(key, 1, 4), 2)
    assert.equal(nextTrapOptionIndex(key, 3, 4), 0)
  }

  for (const key of ['ArrowLeft', 'ArrowUp']) {
    assert.equal(nextTrapOptionIndex(key, 2, 4), 1)
    assert.equal(nextTrapOptionIndex(key, 0, 4), 3)
  }
  assert.equal(nextTrapOptionIndex('ArrowRight', 0, 1), 0)
})

test('trap picker leaves activation and tab keys to the browser', () => {
  for (const key of [' ', 'Enter', 'Tab', 'Escape'])
    assert.equal(nextTrapOptionIndex(key, 0, 4), undefined)
  assert.equal(nextTrapOptionIndex('ArrowRight', -1, 4), undefined)
})
