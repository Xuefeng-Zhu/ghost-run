import {requestExpandedMode} from '@devvit/web/client'
import {
  crownHolderLine,
  FIRST_RUN_MESSAGE,
  timeText,
  trapAuthorsLine,
  utcDate,
} from '../shared/api.ts'
import {ELEMENT_INFO, elementKinds} from '../shared/elements.ts'
import {createBoard} from './board.ts'
import {element} from './dom.ts'
import {getPreview} from './fetch.ts'
import {dailyQuirk} from './quirks.ts'
import {installTrapDialog, updateTrapButton} from './trap-dialog.ts'

const start = element('start-btn', HTMLButtonElement)
const canvas = element('splash-maze', HTMLCanvasElement)
const note = element('splash-note')
const elements = element('splash-elements')
const label = element('splash-maze-label')
const date = element('splash-date', HTMLTimeElement)
const runners = element('splash-runners')
const best = element('splash-best')
const traps = element('splash-traps')
const placeTrap = element('splash-place-trap', HTMLButtonElement)

const dateLabel = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
let board: ReturnType<typeof createBoard> | undefined
installTrapDialog([placeTrap], access => updateTrapButton(placeTrap, access))

start.addEventListener('click', event => {
  requestExpandedMode(event, 'game', {title: 'Ghost Run'})
})

async function refresh() {
  try {
    const preview = await getPreview()
    date.dateTime = preview.date
    date.textContent = dateLabel.format(new Date(preview.date))
    label.textContent = `${preview.name} · ${preview.size}×${preview.size}`
    const names = preview.maze.elements
      ? elementKinds(preview.date).map(kind => ELEMENT_INFO[kind].name)
      : []
    elements.hidden = !names.length
    elements.textContent = `${preview.date === utcDate() ? 'Today' : 'Path elements'}: ${names.join(', ')}`
    const quirk = dailyQuirk(preview.date)
    const quirkLegend = element('splash-quirk')
    quirkLegend.hidden = !quirk
    quirkLegend.textContent = quirk ? `${quirk.title} · ${quirk.help}` : ''
    runners.textContent = String(preview.total)
    best.textContent =
      preview.bestTimeMs === null ? '—' : `${timeText(preview.bestTimeMs)}s`
    const crown = element('splash-crown')
    crown.hidden = !preview.crown
    crown.textContent = preview.crown ? crownHolderLine(preview.crown) : ''
    traps.textContent = trapAuthorsLine(preview.trapAuthors, preview.date)
    traps.hidden = !traps.textContent
    updateTrapButton(placeTrap, preview.trapAccess)
    note.textContent = preview.total
      ? ''
      : preview.date === utcDate()
        ? FIRST_RUN_MESSAGE
        : 'This maze went unclaimed.'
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
