import {requestExpandedMode} from '@devvit/web/client'
import {FIRST_RUN_MESSAGE, timeText, utcDate} from '../shared/api.ts'
import {generateMaze} from '../shared/maze.ts'
import {createBoard} from './board.ts'
import {element} from './dom.ts'
import {getPreview} from './fetch.ts'

const start = element('start-btn', HTMLButtonElement)
const canvas = element('splash-maze', HTMLCanvasElement)
const note = element('splash-note')
const label = element('splash-maze-label')
const date = element('splash-date', HTMLTimeElement)
const runners = element('splash-runners')
const best = element('splash-best')

const dateLabel = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
let board: ReturnType<typeof createBoard> | undefined

start.addEventListener('click', event => {
  requestExpandedMode(event, 'game', {title: 'Ghost Run'})
})

async function refresh() {
  try {
    const preview = await getPreview()
    date.dateTime = preview.date
    date.textContent = dateLabel.format(new Date(preview.date))
    label.textContent = `${preview.name} · ${preview.size}×${preview.size}`
    runners.textContent = String(preview.total)
    best.textContent =
      preview.bestTimeMs === null ? '—' : `${timeText(preview.bestTimeMs)}s`
    note.textContent = preview.total
      ? ''
      : preview.date === utcDate()
        ? FIRST_RUN_MESSAGE
        : 'This maze went unclaimed.'
    if (!board) {
      board = createBoard(canvas, generateMaze(preview.date, preview.version), {
        preview: true,
        showPlayer: false,
      })
    }
  } catch {
    note.textContent = 'Live stats are temporarily unavailable.'
  }
}

window.addEventListener('focus', () => void refresh())
void refresh()
