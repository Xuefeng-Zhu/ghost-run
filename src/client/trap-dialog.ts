import {neighbor} from '../shared/grid.ts'
import {
  nextPortalGroup,
  TRAP_NAMES,
  type TrapAccess,
  type TrapBoard,
  type TrapKind,
  trapCellAvailable,
} from '../shared/traps.ts'
import {createBoard, drawTileIcon} from './board.ts'
import {element} from './dom.ts'
import {getTrapBoard, saveTrap} from './fetch.ts'

const TRAP_HINTS = {
  mud: 'Cross at half speed',
  boost: '40% less time',
  ice: 'Slide past a junction',
  oneWay: 'Cross one way only',
  conveyor: 'Pushes at stops',
  portal: 'Warp between pads',
} satisfies Record<TrapKind, string>

export function nextTrapOptionIndex(key: string, index: number, count: number) {
  if (index < 0) return
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % count
  if (key === 'ArrowLeft' || key === 'ArrowUp')
    return (index + count - 1) % count
}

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
          <p class="trap-element-label" id="trap-kind-label">Element</p>
          <div class="trap-picker" id="trap-kind" role="radiogroup" aria-labelledby="trap-kind-label"></div>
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
  const picker = element('trap-kind')
  const direction = element('trap-direction', HTMLSelectElement)
  const directionLabel = element('trap-direction-label')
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
  let choice: TrapKind | undefined
  let options: {
    kind: TrapKind
    button: HTMLButtonElement
    icon: HTMLCanvasElement
  }[] = []
  let selected: number[] = []
  let cells: HTMLButtonElement[] = []
  let saving = false
  let opening = 0

  function updateSelection() {
    directionLabel.hidden = choice !== 'oneWay' && choice !== 'conveyor'
    help.textContent =
      choice === 'portal' ? 'Pick two empty cells.' : 'Pick an empty cell.'
    const count = choice === 'portal' ? 2 : 1
    submit.disabled = selected.length !== count || saving
    for (const {kind, button} of options) {
      const checked = kind === choice
      button.setAttribute('aria-checked', String(checked))
      button.tabIndex = checked ? 0 : -1
      button.disabled = saving
    }
    for (const [index, cell] of cells.entries())
      cell.setAttribute('aria-pressed', String(selected.includes(index)))
  }

  function selectKind(kind: TrapKind) {
    if (saving || choice === kind) return
    choice = kind
    selected = []
    status.textContent = ''
    updateSelection()
  }

  function render(next: TrapBoard) {
    data = next
    selected = []
    stage.hidden = false
    element('trap-date').textContent = dateLabel.format(
      new Date(next.maze.date),
    )
    const {access, kinds, maze} = next
    choice = access === 'available' ? kinds[0] : undefined
    element('trap-options').hidden =
      layer.hidden =
      help.hidden =
      submit.hidden =
        !choice
    status.textContent =
      access === 'placed'
        ? 'Your trap is saved while you stay in the top three.'
        : choice
          ? ''
          : 'No elements are available for this maze.'
    board?.disconnect()
    board = createBoard(element('trap-maze', HTMLCanvasElement), maze, {
      preview: true,
      crop: false,
      showPlayer: false,
    })
    if (!choice) return

    const group = nextPortalGroup(maze.elements)
    const heading = Number(direction.value)
    options = kinds.map(kind => {
      const button = document.createElement('button')
      const icon = document.createElement('canvas')
      const name = document.createElement('span')
      const hint = document.createElement('span')
      button.type = 'button'
      button.className = 'trap-option'
      button.setAttribute('role', 'radio')
      button.setAttribute('aria-labelledby', `trap-option-${kind}-name`)
      button.setAttribute('aria-describedby', `trap-option-${kind}-hint`)
      icon.setAttribute('aria-hidden', 'true')
      name.id = `trap-option-${kind}-name`
      name.className = 'trap-option-name'
      name.textContent = TRAP_NAMES[kind]
      hint.id = `trap-option-${kind}-hint`
      hint.className = 'trap-option-hint'
      hint.textContent = TRAP_HINTS[kind]
      if (kind === 'portal') drawTileIcon(icon, {kind, to: 0, group})
      else if (kind === 'oneWay' || kind === 'conveyor')
        drawTileIcon(icon, {kind, direction: heading})
      else drawTileIcon(icon, {kind})
      button.append(icon, name, hint)
      button.addEventListener('click', () => selectKind(kind))
      return {kind, button, icon}
    })
    picker.replaceChildren(...options.map(({button}) => button))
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
        else if (choice === 'portal' && selected.length === 1)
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
    if (!choice || !data || submit.disabled || data.access === 'placed') return
    saving = close.disabled = direction.disabled = true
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
      saving = close.disabled = direction.disabled = false
      if (choice) updateSelection()
      if (saved) close.focus()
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
  picker.addEventListener('keydown', event => {
    const index = options.findIndex(({button}) => button === event.target)
    const next = nextTrapOptionIndex(event.key, index, options.length)
    if (next === undefined || saving) return
    const option = options[next]
    if (!option) return
    event.preventDefault()
    selectKind(option.kind)
    option.button.focus()
  })
  direction.addEventListener('change', () => {
    status.textContent = ''
    const heading = Number(direction.value)
    for (const {kind, icon} of options)
      if (kind === 'oneWay' || kind === 'conveyor')
        drawTileIcon(icon, {kind, direction: heading})
  })
  element('trap-form').addEventListener('submit', event => {
    event.preventDefault()
    void save()
  })
}
