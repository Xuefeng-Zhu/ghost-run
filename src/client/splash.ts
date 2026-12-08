import {requestExpandedMode} from '@devvit/web/client'
import {timeText, trapAuthorsLine, utcDate} from '../shared/api.ts'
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
const traps = element('splash-traps')

const dateLabel = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
let board: ReturnType<typeof createBoard> | undefined

function showDate(value: string) {
  date.dateTime = value
  date.textContent = dateLabel.format(new Date(value))
}

showDate(utcDate())

start.addEventListener('click', event => {
  requestExpandedMode(event, 'game', {title: 'Ghost Run'})
})

async function refresh() {
  try {
    const preview = await getPreview()
    showDate(preview.date)
    label.textContent = `${preview.name} · ${preview.size}×${preview.size}`
    runners.textContent = String(preview.total)
    best.textContent =
      preview.bestTimeMs === null ? '—' : `${timeText(preview.bestTimeMs)}s`
    element('splash-crown').textContent = preview.crown
      ? `u/${preview.crown.name}`
      : 'Unclaimed'
    traps.textContent = trapAuthorsLine(preview.trapAuthors, preview.date)
    traps.hidden = !traps.textContent
    note.textContent = ''
    board?.disconnect()
    board = createBoard(canvas, preview.maze, {
      preview: true,
      showPlayer: false,
    })
  } catch {
    note.textContent = 'Live stats are temporarily unavailable.'
  }
}

window.addEventListener('focus', () => void refresh())
void refresh()
