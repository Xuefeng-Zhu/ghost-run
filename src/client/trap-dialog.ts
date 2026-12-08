import {ELEMENT_INFO} from '../shared/elements.ts'
import {neighbor} from '../shared/grid.ts'
import {
  TRAP_NAMES,
  type TrapAccess,
  type TrapBoard,
  type TrapKind,
  trapCellAvailable,
} from '../shared/traps.ts'
import {createBoard} from './board.ts'
import {element} from './dom.ts'
import {getTrapBoard, saveTrap} from './fetch.ts'

export function updateTrapButton(
  button: HTMLButtonElement,
  access?: TrapAccess,
) {
  button.hidden = !access
  button.textContent =
    access === 'placed'
      ? 'View your trap for tomorrow'
      : 'Place your trap for tomorrow'
}

export function installTrapDialog(
  buttons: HTMLButtonElement[],
  onAccess: (access: TrapAccess) => void,
) {
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <dialog class="trap-dialog" id="trap-dialog" aria-labelledby="trap-title">
      <form id="trap-form">
        <header>
          <h2 id="trap-title">Tomorrow’s maze</h2>
          <button class="icon-button" id="trap-close" aria-label="Close trap placement" type="button" autofocus>×</button>
        </header>
        <p class="trap-date" id="trap-date"></p>
        <div class="trap-options" id="trap-options" hidden>
          <label>Element <select id="trap-kind"></select></label>
          <label id="trap-direction-label" hidden>
            Direction
            <select id="trap-direction">
              <option value="0">↑ Up</option>
              <option value="1">→ Right</option>
              <option value="2">↓ Down</option>
              <option value="3">← Left</option>
            </select>
          </label>
        </div>
        <p class="trap-help" id="trap-help" hidden></p>
        <div class="trap-board" id="trap-board" hidden>
          <canvas id="trap-maze" role="img" aria-label="Tomorrow’s maze"></canvas>
          <div class="trap-cells" id="trap-cells" role="group" aria-label="Placement cells. Use arrow keys to move." hidden></div>
        </div>
        <p class="trap-status" id="trap-status" role="status"></p>
        <button class="button primary" id="trap-save" type="submit" hidden>Save trap</button>
      </form>
    </dialog>
  `,
  )

  const dialog = element('trap-dialog', HTMLDialogElement)
  const close = element('trap-close', HTMLButtonElement)
  const kind = element('trap-kind', HTMLSelectElement)
  const direction = element('trap-direction', HTMLSelectElement)
  const help = element('trap-help')
  const stage = element('trap-board')
  const layer = element('trap-cells')
  const status = element('trap-status')
  const submit = element('trap-save', HTMLButtonElement)
  const dateLabel = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
  let data: TrapBoard | undefined
  let board: ReturnType<typeof createBoard> | undefined
  let selected: number[] = []
  let cells: HTMLButtonElement[] = []
  let saving = false
  let opening = 0

  function updateSelection() {
    const choice = kind.value as TrapKind
    element('trap-direction-label').hidden =
      choice !== 'oneWay' && choice !== 'conveyor'
    help.textContent = `${choice === 'portal' ? 'Pick two empty cells.' : 'Pick an empty cell.'} ${ELEMENT_INFO[choice].help}`
    const count = choice === 'portal' ? 2 : 1
    submit.disabled = selected.length !== count || saving
    for (const [index, cell] of cells.entries())
      cell.setAttribute('aria-pressed', String(selected.includes(index)))
  }

  function render(next: TrapBoard) {
    data = next
    selected = []
    stage.hidden = false
    element('trap-date').textContent = dateLabel.format(
      new Date(next.maze.date),
    )
    const placed = next.access === 'placed'
    element('trap-options').hidden =
      layer.hidden =
      help.hidden =
      submit.hidden =
        placed
    status.textContent = placed
      ? 'Your trap is saved while you stay in the top three.'
      : ''
    board?.disconnect()
    const {maze} = next
    board = createBoard(element('trap-maze', HTMLCanvasElement), maze, {
      preview: true,
      crop: false,
      showPlayer: false,
    })
    if (placed) return

    kind.replaceChildren(
      ...next.kinds.map(value => new Option(TRAP_NAMES[value], value)),
    )
    layer.style.setProperty('--maze-size', String(maze.size))
    const first = maze.passages.findIndex((_, index) =>
      trapCellAvailable(maze, index),
    )
    cells = maze.passages.map((_, index) => {
      const cell = document.createElement('button')
      const available = trapCellAvailable(maze, index)
      cell.type = 'button'
      cell.tabIndex = index === first ? 0 : -1
      const row = Math.floor(index / maze.size) + 1
      const column = (index % maze.size) + 1
      cell.setAttribute(
        'aria-label',
        `Row ${row}, column ${column}${available ? '' : ', unavailable'}`,
      )
      cell.setAttribute('aria-disabled', String(!available))
      cell.addEventListener('focus', () => {
        const previous = cells.find(item => item.tabIndex === 0)
        if (previous) previous.tabIndex = -1
        cell.tabIndex = 0
      })
      cell.addEventListener('click', () => {
        if (!available || saving) return
        if (selected.includes(index))
          selected = selected.filter(value => value !== index)
        else if (kind.value === 'portal' && selected.length === 1)
          selected.push(index)
        else selected = [index]
        status.textContent = ''
        updateSelection()
      })
      cell.addEventListener('keydown', event => {
        const heading = [
          'ArrowUp',
          'ArrowRight',
          'ArrowDown',
          'ArrowLeft',
        ].indexOf(event.key)
        if (heading < 0) return
        event.preventDefault()
        cells[neighbor(maze.size, index, heading)]?.focus()
      })
      return cell
    })
    layer.replaceChildren(...cells)
    updateSelection()
  }

  async function open() {
    if (dialog.open) return
    const current = ++opening
    data = undefined
    element('trap-date').textContent = ''
    stage.hidden =
      element('trap-options').hidden =
      help.hidden =
      submit.hidden =
        true
    status.textContent = 'Loading tomorrow’s maze…'
    dialog.showModal()
    try {
      const next = await getTrapBoard()
      if (!dialog.open || current !== opening) return
      render(next)
      onAccess(next.access)
    } catch (error) {
      if (dialog.open && current === opening)
        status.textContent =
          error instanceof Error
            ? error.message
            : 'The placement screen is unavailable.'
    }
  }

  async function save() {
    if (!data || submit.disabled || data.access === 'placed') return
    const choice = kind.value as TrapKind
    saving = close.disabled = kind.disabled = direction.disabled = true
    status.textContent = 'Saving your trap…'
    updateSelection()
    let saved = false
    try {
      const next = await saveTrap({
        kind: choice,
        cells: selected,
        ...((choice === 'oneWay' || choice === 'conveyor') && {
          direction: Number(direction.value),
        }),
      })
      render(next)
      onAccess(next.access)
      saved = true
    } catch (error) {
      status.textContent =
        error instanceof Error ? error.message : 'Could not save the placement.'
    } finally {
      saving = close.disabled = kind.disabled = direction.disabled = false
      if (saved) close.focus()
      else updateSelection()
    }
  }

  for (const button of buttons)
    button.addEventListener('click', () => void open())
  close.addEventListener('click', () => dialog.close())
  dialog.addEventListener('cancel', event => {
    if (saving) event.preventDefault()
  })
  dialog.addEventListener('close', () => {
    if (!dialog.open) board?.disconnect()
  })
  kind.addEventListener('change', () => {
    selected = []
    status.textContent = ''
    updateSelection()
  })
  direction.addEventListener('change', () => {
    status.textContent = ''
  })
  element('trap-form').addEventListener('submit', event => {
    event.preventDefault()
    void save()
  })
}
