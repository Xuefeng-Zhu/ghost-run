import {canRunAsUser, navigateTo, showLoginPrompt} from '@devvit/web/client'
import {
  crownHolderLine,
  crownResultLine,
  FIRST_RUN_MESSAGE,
  type Ghost,
  type GhostLabel,
  ghostResultLine,
  type Mode,
  type RunResult,
  resultShareText,
  type Today,
  timeText,
  trapAuthorsLine,
  trapCostLine,
  utcDate,
} from '../shared/api.ts'
import {ELEMENT_INFO, elementKinds, ORB_BONUS_MS} from '../shared/elements.ts'
import {exits, type Maze, move} from '../shared/maze.ts'
import {advance, type Runner, startRunner} from '../shared/movement.ts'
import {
  COUNTDOWN,
  encodeLog,
  type Input,
  MAX_TIME_MS,
  replayRun,
  type Segment,
  segmentProgress,
} from '../shared/replay.ts'
import {costliestTrap, type TrapAccess} from '../shared/traps.ts'
import {
  type BoardFrame,
  createBoard,
  ghostColor,
  ghostName,
  type RacingGhost,
} from './board.ts'
import {element} from './dom.ts'
import {
  abandonRun,
  beginRun,
  getNextPost,
  getToday,
  postResult,
  submitResult,
} from './fetch.ts'
import {type DailyQuirk, dailyQuirk, quirkDirection} from './quirks.ts'
import {createSound} from './sound.ts'
import {installTrapDialog, updateTrapButton} from './trap-dialog.ts'

type Race = {
  attemptId: string
  maze: Maze
  quirk?: DailyQuirk
  mode: Mode
  guest: boolean
  ghosts: RacingGhost[]
  distances: number[]
  phase: number
  phaseAt: number | null
  startsAt?: number
  steps: Input[]
  segments: Segment[]
  runner: Runner
  bonusMs: number
  effectAt: number
  queued: number | null
  passAt: number
  bump: BoardFrame['bump']
  burst?: BoardFrame['burst']
  finishedAt?: number
  animation?: number
}
type PresentOptions = {lobby?: boolean; focus?: boolean}
type ResultOptions = {focus?: boolean; fresh?: boolean}
type Gesture = {id: number; x: number; y: number; moved: boolean}

const game = element('game')
const canvas = element('maze', HTMLCanvasElement)
const mazeLock = element('maze-lock')
const cue = element('cue')
const timer = element('timer')
const ranked = element('ranked', HTMLButtonElement)
const practice = element('practice', HTMLButtonElement)
const again = element('again', HTMLButtonElement)
const home = element('home', HTMLButtonElement)
const share = element('share', HTMLButtonElement)
const shareLabel = element('share-label')
const shareIcon = element('share-icon')
const rankedLabel = element('ranked-label')
const manualShare = element('manual-share', HTMLTextAreaElement)
const pass = element('pass')
const hint = element('start-hint')
const leave = element('leave', HTMLButtonElement)
const replayButton = element('replay', HTMLButtonElement)
const sound = createSound(element('sound', HTMLButtonElement))
const controls = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-direction]'),
).sort((a, b) => Number(a.dataset.direction) - Number(b.dataset.direction))
const retry = element('retry', HTMLButtonElement)
const lobbyNext = element('lobby-next', HTMLAnchorElement)
const resultNext = element('next-maze', HTMLAnchorElement)
const trapButtons = [
  element('lobby-place-trap', HTMLButtonElement),
  element('result-place-trap', HTMLButtonElement),
]
const screenParts: Record<'loading' | 'home' | 'race' | 'result', string[]> = {
  loading: [],
  home: ['intro', 'map-meta', 'board-slot', 'home-controls'],
  race: ['race-hud', 'board-slot', 'race-controls'],
  result: ['result-area'],
}
const allParts = new Set(Object.values(screenParts).flat())
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const touch = matchMedia('(pointer: coarse)')
const keys = ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft']
const arrows = ['↑', '→', '↓', '←']
const countdown = ['3', '2', '1', 'GO'] as const
const dateLabel = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
const timeUnit = document.createElement('span')
timeUnit.textContent = 's'

let today: Today
let board: ReturnType<typeof createBoard> | undefined
let race: Race | undefined
let changing = false
let gesture: Gesture | undefined
let shareFallback = false
let pressedTimer: ReturnType<typeof setTimeout>
let replayFrame: number
let replayBoard: ReturnType<typeof createBoard> | undefined
let finishReplay: ReturnType<typeof replayRun> | undefined
let shownResult: RunResult
let guestBest: Ghost | undefined
let checkedNextAt = 0
let hasSteered = false
try {
  hasSteered = localStorage.getItem('ghost-run:steered') === 'true'
} catch {}

function setTrapAccess(access?: TrapAccess) {
  today.trapAccess = access
  for (const button of trapButtons) updateTrapButton(button, access)
}

installTrapDialog(trapButtons, setTrapAccess)

function setScreen(screen: keyof typeof screenParts) {
  if (screen !== 'result') {
    cancelAnimationFrame(replayFrame)
    replayBoard?.disconnect()
    replayBoard = undefined
    finishReplay = undefined
  }
  game.dataset.screen = screen
  for (const part of allParts)
    element(part).hidden = !screenParts[screen].includes(part)
  element('masthead-name').textContent =
    screen === 'home' ? 'Daily maze' : 'Ghost Run'
  if (screen !== 'race') {
    hint.hidden = true
    setCue('')
    gesture = undefined
  }
  retry.hidden = true
  setNotice('')
  if (screen !== 'race' && screen !== 'home') showElementLegend(undefined)
}

function setNotice(message: string) {
  const notice = element('notice')
  notice.textContent = message
  notice.hidden = !message
}

function timeWithUnit(element: HTMLElement, ms: number) {
  element.replaceChildren(timeText(ms), timeUnit.cloneNode(true))
}

function withSmall(element: HTMLElement, value: string, detail: string) {
  const small = document.createElement('small')
  small.textContent = detail
  element.replaceChildren(value, ' ', small)
}

function nextMazeClock() {
  const now = new Date()
  if (today?.trapAccess && today.date !== utcDate(now.getTime()))
    setTrapAccess()
  const next = new Date(now)
  next.setUTCHours(24, 0, 0, 0)
  const seconds = Math.ceil((next.getTime() - now.getTime()) / 1000)
  const label = [
    Math.floor(seconds / 3600),
    Math.floor(seconds / 60) % 60,
    seconds % 60,
  ]
    .map(value => String(value).padStart(2, '0'))
    .join(':')
  for (const clock of [
    element('countdown', HTMLTimeElement),
    document.querySelector<HTMLTimeElement>('#spent-countdown'),
  ]) {
    if (!clock) continue
    clock.dateTime = next.toISOString()
    clock.textContent = label
  }
  if (
    today &&
    today.date !== utcDate(now.getTime()) &&
    !changing &&
    !race &&
    now.getTime() - checkedNextAt >= 30_000
  ) {
    checkedNextAt = now.getTime()
    void refreshNextPost()
  }
}

async function refreshNextPost() {
  try {
    const {url} = await getNextPost()
    if (!url) return
    for (const link of [lobbyNext, resultNext]) {
      link.href = url
      link.hidden = false
    }
    element('next-maze-label').hidden = true
    element('countdown').hidden = true
  } catch {
    // Keep showing the midnight countdown while the new post opens.
  }
}

function ghostIcon(color?: string) {
  const icon = document.createElement('i')
  icon.className = 'ghost-icon'
  icon.setAttribute('aria-hidden', 'true')
  if (color) icon.style.setProperty('--ghost', color)
  return icon
}

function ghostList(element: HTMLElement, ghosts: GhostLabel[]) {
  element.replaceChildren(
    ...ghosts.map((ghost, index) => {
      const item = document.createElement('li')
      const color = ghostColor(ghost, index)
      item.style.setProperty('--ghost', color)
      const name = document.createElement('span')
      name.textContent = ghostName(ghost)
      item.append(ghostIcon(), name)
      return item
    }),
  )
}

function showHint(maze: Maze, inRace: boolean, quirk?: DailyQuirk) {
  const direction = exits(maze, maze.start)[0]
  hint.hidden = hasSteered && quirk?.kind !== 'mirror'
  hint.dataset.arrow =
    direction === undefined
      ? ''
      : (arrows[quirkDirection(direction, quirk)] ?? '')
  hint.textContent = inRace ? (touch.matches ? 'Swipe' : 'Press') : 'Start here'
}

function showElementLegend(kinds: Today['elementKinds'], training = false) {
  const legend = element('element-legend', HTMLDetailsElement)
  legend.hidden = !kinds?.length
  legend.open = false
  if (!kinds?.length) return
  element('element-summary').textContent = training
    ? 'Training elements'
    : 'Path elements'
  element('element-list').replaceChildren(
    ...kinds.map(kind => {
      const {title, icon, color, help} = ELEMENT_INFO[kind]
      const row = document.createElement('li')
      const mark = document.createElement('span')
      mark.textContent = icon
      mark.style.color = color
      mark.setAttribute('aria-hidden', 'true')
      const name = document.createElement('strong')
      name.textContent = title
      row.append(mark, name, ` · ${help}`)
      return row
    }),
  )
}

function showBoard(maze: Maze | null, quirk?: DailyQuirk) {
  board?.disconnect()
  canvas.hidden = !maze
  mazeLock.hidden = Boolean(maze)
  board = maze ? createBoard(canvas, maze, {quirk}) : undefined
}

function present(
  data: Today,
  {lobby = false, focus = true}: PresentOptions = {},
) {
  today = data
  setTrapAccess(data.trapAccess)
  element('date', HTMLTimeElement).dateTime = data.date
  element('date').textContent = dateLabel.format(new Date(data.date))
  if (data.maze && data.rankedResult && !lobby) {
    showResult(data.rankedResult, data.maze, data.rankedReplay, {focus})
    return
  }

  const {ghosts, total} = data.community
  element('map-name').textContent = data.name
  element('map-size').textContent = `${data.size}×${data.size}`
  element('home-streak').textContent = data.streak
    ? `✦ ${data.streak}-day streak`
    : ''
  element('lobby-total').textContent =
    `${total} ${total === 1 ? 'runner' : 'runners'}`
  const [leader] = ghosts
  const crown = ghosts.find(ghost => ghost.crown)
  const crownLine = element('lobby-crown')
  crownLine.hidden = !crown
  crownLine.textContent = crown ? crownHolderLine(crown) : ''
  const traps = element('lobby-traps')
  traps.textContent = trapAuthorsLine(data.trapAuthors, data.date)
  traps.hidden = !traps.textContent
  element('lobby-best').textContent =
    leader && !crown ? `Best ${timeText(leader.timeMs)}s` : ''
  ghostList(element('lobby-ghosts'), ghosts.slice(0, 3))
  const empty = element('empty-field')
  empty.textContent =
    data.date === utcDate() ? FIRST_RUN_MESSAGE : 'This maze went unclaimed.'
  empty.hidden = total > 0
  const log = element('run-log', HTMLDetailsElement)
  log.hidden = !ghosts.length
  element('run-log-entries').replaceChildren(
    ...ghosts.map((ghost, i) => {
      const row = document.createElement('li')
      row.style.setProperty('--ghost', ghostColor(ghost, i))
      const name = document.createElement('span')
      name.textContent = ghostName(ghost)
      const time = document.createElement('strong')
      time.textContent = `${timeText(ghost.timeMs)}s`
      row.append(name, time)
      return row
    }),
  )

  const isSpent = data.rankedStatus === 'spent'
  const isClosed = data.rankedStatus === 'closed'
  const guest = data.rankedStatus === 'guest'
  ranked.hidden = isSpent || isClosed
  rankedLabel.textContent = guest
    ? 'Log in to build'
    : data.rankedResult
      ? 'View ranked result'
      : 'Run ranked'
  ranked.parentElement?.classList.toggle('practice-only', ranked.hidden)
  practice.classList.toggle('primary', ranked.hidden)
  practice.classList.toggle('secondary', !ranked.hidden)
  practice.textContent = guest
    ? 'Tour maze'
    : data.date < utcDate()
      ? 'Practice'
      : 'Practice · New maze'
  const note = element('ranked-note')
  if (isSpent) {
    const clock = document.createElement('time')
    clock.id = 'spent-countdown'
    note.replaceChildren('Ranked attempt used · Next maze in ', clock)
  } else {
    note.textContent = guest
      ? 'Log in to save a ranked run.'
      : isClosed
        ? 'Ranked runs have closed for this maze.'
        : data.rankedResult
          ? 'Your ranked result is saved'
          : 'One ranked attempt per day'
  }
  setScreen('home')
  const trainingLegend =
    !data.elementKinds && !!data.user && data.date === utcDate()
  showElementLegend(
    trainingLegend ? elementKinds(data.date) : data.elementKinds,
    trainingLegend,
  )
  const quirk = dailyQuirk(data.date)
  const quirkLegend = element('lobby-quirk')
  quirkLegend.hidden = !quirk
  quirkLegend.textContent = quirk ? `${quirk.title} · ${quirk.help}` : ''
  showBoard(data.maze, quirk)
  if (data.maze) showHint(data.maze, false, quirk)
  nextMazeClock()
  if (focus) element('title').focus({preventScroll: true})
}

async function returnHome(options?: PresentOptions) {
  if (changing) return
  changing = true
  try {
    if (race) {
      if (race.animation !== undefined) cancelAnimationFrame(race.animation)
      const previous = race
      race = undefined
      if (!previous.guest && previous.finishedAt === undefined) {
        await abandonRun({
          attemptId: previous.attemptId,
          mode: previous.mode,
        }).catch(() => {})
      }
    }
    present(await getToday(), options)
  } catch (error) {
    present(today, options)
    setNotice(error instanceof Error ? error.message : 'Something went wrong.')
  } finally {
    changing = false
  }
}

function setDirectionControls(disabled: boolean) {
  for (const control of controls) {
    control.disabled = disabled
    if (disabled) control.classList.remove('pressed')
  }
}

function setCue(text: string) {
  if (cue.dataset.phase === text) return
  cue.dataset.phase = text
  element('cue-text').textContent = text
  element('race-status').textContent = text
  cue.hidden = !text
  if (text && !reducedMotion.matches && typeof cue.animate === 'function') {
    const label = element('cue-text')
    for (const animation of label.getAnimations()) animation.cancel()
    label.animate(
      [
        {transform: 'scale(.88)', opacity: 0.55},
        {transform: 'scale(1)', opacity: 1},
      ],
      {duration: 165, easing: 'cubic-bezier(.18,.85,.25,1)'},
    )
  }
}

function vibrate(pattern: number | number[]) {
  if (!reducedMotion.matches) navigator.vibrate?.(pattern)
}

function exitDistances(maze: Maze) {
  const distances = Array<number>(maze.passages.length).fill(-1)
  distances[maze.exit] = 0
  const cells = [maze.exit]
  for (const cell of cells) {
    for (const direction of exits(maze, cell)) {
      const next = move(maze, cell, direction)
      if (distances[next] !== -1) continue
      distances[next] = (distances[cell] ?? 0) + 1
      cells.push(next)
    }
  }
  return distances
}

function distanceAt(
  segments: Segment[],
  time: number,
  distances: number[],
  start: number,
) {
  const segment = segments.findLast(({at}) => at <= time)
  if (!segment) return distances[start] ?? 0
  const {path} = segment
  if (time >= segment.end) return distances[path.at(-1) ?? path[1]] ?? 0
  const position = segmentProgress(segment, time)
  const cell = Math.floor(position)
  const distance = distances[path[cell] ?? path[0]] ?? 0
  const nextDistance = distances[path[cell + 1] ?? path[1]] ?? distance
  return distance + (nextDistance - distance) * (position - cell)
}

async function startRace(mode: Mode) {
  if (changing) return
  sound.unlock()
  changing = true
  ranked.disabled = practice.disabled = again.disabled = true
  try {
    const guest = !today.user
    const {attemptId, maze, opponents, training} = today.user
      ? await beginRun(mode)
      : {
          attemptId: crypto.randomUUID(),
          maze: today.maze,
          opponents: guestBest
            ? [...today.community.ghosts, guestBest]
            : today.community.ghosts,
          training: false,
        }
    if (mode === 'ranked') today = {...today, rankedStatus: 'spent'}
    const ghosts = opponents.map(ghost => ({
      ...ghost,
      ...replayRun(maze, ghost.log),
    }))
    const quirk = dailyQuirk(today.date)
    race = {
      attemptId,
      maze,
      quirk,
      mode,
      guest,
      ghosts,
      distances: exitDistances(maze),
      phase: 0,
      phaseAt: null,
      steps: [],
      segments: [],
      runner: startRunner(maze),
      bonusMs: 0,
      effectAt: -1,
      queued: null,
      passAt: -Infinity,
      bump: undefined,
    }
    gesture = undefined
    setScreen('race')
    const kinds = maze.elements ? elementKinds(maze.date) : undefined
    showElementLegend(kinds, training)
    element('race-bonus').hidden = true
    hint.hidden = true
    pass.hidden = true
    pass.textContent = ''
    setDirectionControls(true)
    leave.disabled = false
    element('run-mode').textContent =
      mode === 'ranked'
        ? 'Ranked run'
        : guest
          ? 'Maze tour'
          : training
            ? 'Training maze'
            : 'Practice run'
    timeWithUnit(timer, 0)
    element('race-field-label').textContent = 'Ghost field'
    element('race-field').textContent = ghosts.length
      ? `${ghosts.length} ghosts ready`
      : 'Solo run'
    element('steer-hint').textContent = touch.matches
      ? 'Swipe or tap arrows'
      : 'Swipe or use arrow keys'
    element('race-legend').textContent =
      quirk?.help ?? 'Glide to the next junction.'
    controls[1]?.setAttribute(
      'aria-label',
      quirk?.kind === 'mirror' ? 'Right arrow, moves left' : 'Move right',
    )
    controls[3]?.setAttribute(
      'aria-label',
      quirk?.kind === 'mirror' ? 'Left arrow, moves right' : 'Move left',
    )
    setCue(countdown[0])
    showBoard(maze, quirk)
    raceFrame(race, 0)
    canvas.focus({preventScroll: true})
    race.animation = requestAnimationFrame(tick)
  } catch (error) {
    const latest = await getToday().catch(() => undefined)
    if (latest && mode === 'ranked' && latest.rankedStatus !== 'available')
      present(latest)
    setNotice(error instanceof Error ? error.message : 'Something went wrong.')
  } finally {
    changing = false
    ranked.disabled = practice.disabled = again.disabled = false
  }
}

function advanceCountdown(race: Race, now: number) {
  if (race.phaseAt === null) {
    race.phaseAt = now
    if (race.phase < 3) sound.play('countdown')
    return
  }
  const duration = COUNTDOWN[race.phase]
  if (duration === undefined || now - race.phaseAt < duration) return
  race.phaseAt = now
  race.phase++
  const cue = countdown[race.phase]
  if (cue) {
    setCue(cue)
    if (race.phase < 3) sound.play('countdown')
    return
  }
  setCue('')
  element('race-status').textContent = 'Race started'
  race.startsAt = performance.now()
  setDirectionControls(false)
  showHint(race.maze, true, race.quirk)
  sound.play('go')
  vibrate(9)
}

function playMove(race: Race, direction: number, at: number) {
  const step = advance(race.maze, race.runner, direction, at)
  if (!step) {
    if (!race.bump || at - race.bump.at > 130) {
      race.bump = {at, direction}
      sound.play('wall')
      vibrate(12)
    }
    return
  }

  hint.hidden = true
  if (!hasSteered) {
    hasSteered = true
    try {
      localStorage.setItem('ghost-run:steered', 'true')
    } catch {}
  }
  race.steps.push({at, direction})
  race.segments.push(step.segment)
  race.runner = step.runner
  race.bump = undefined
  sound.play('move')
}

function flushQueued(race: Race, at: number) {
  const end = race.segments.at(-1)?.end ?? 0
  if (race.queued === null || at < end || race.runner.cell === race.maze.exit)
    return
  const direction = race.queued
  race.queued = null
  playMove(race, direction, end)
}

function steer(input: number) {
  if (
    !race ||
    race.finishedAt !== undefined ||
    race.startsAt === undefined ||
    race.runner.cell === race.maze.exit
  )
    return
  const at = Math.max(0, Math.floor(performance.now() - race.startsAt))
  if (at >= MAX_TIME_MS) return

  for (const control of controls)
    control.classList.toggle('pressed', control === controls[input])
  clearTimeout(pressedTimer)
  pressedTimer = setTimeout(
    () => controls[input]?.classList.remove('pressed'),
    130,
  )

  flushQueued(race, at)
  if (race.runner.cell === race.maze.exit) return
  const direction = quirkDirection(input, race.quirk)
  if (at < (race.segments.at(-1)?.end ?? 0)) {
    race.queued = direction
  } else {
    playMove(race, direction, at)
  }
}

function updatePass(race: Race, time: number) {
  if (time - race.passAt >= 1400) pass.hidden = true
  const {maze, distances} = race
  const player = distanceAt(race.segments, time, distances, maze.start)
  for (const [index, ghost] of race.ghosts.entries()) {
    if (ghost.passed || time >= ghost.elapsedMs) continue
    const lead =
      player - distanceAt(ghost.segments, time, distances, maze.start)
    if (lead > 0.25) ghost.wasAhead = true
    if (lead >= -0.25 || !ghost.wasAhead) continue
    ghost.passed = true
    if (time - race.passAt < 850) continue
    const color = ghostColor(ghost, index)
    race.passAt = time
    race.burst = {at: time, color}
    pass.hidden = false
    pass.style.setProperty('--ghost', color)
    pass.textContent = `Passed ${ghost.personal ? 'your PB' : ghostName(ghost)}!`
    sound.play('pass')
    vibrate(16)
  }
}

function raceFrame(race: Race, time: number, extra: Partial<BoardFrame> = {}) {
  board?.draw({
    time,
    segments: race.segments,
    ghosts: race.ghosts,
    bump: race.bump,
    burst: race.burst,
    reduced: reducedMotion.matches,
    guide: !hint.hidden,
    ...extra,
  })
}

function playElementEffects(race: Race, time: number) {
  const played = race.segments.findLastIndex(({end}) => end <= race.effectAt)
  for (let index = played + 1; index < race.segments.length; index++) {
    const segment = race.segments[index]
    if (!segment || segment.at > time) break
    for (const arrival of segment.arrivals ?? []) {
      const {at, effect} = arrival
      if (at <= race.effectAt || at > time || !effect) continue
      sound.play(effect)
      if (effect === 'orb') {
        race.bonusMs += ORB_BONUS_MS
        const bonus = element('race-bonus')
        bonus.textContent = `−${timeText(race.bonusMs)}s orbs`
        bonus.hidden = false
        element('race-status').textContent = 'Time orb collected'
      } else if (effect === 'key') {
        element('race-status').textContent = 'Key collected, gate open'
      } else {
        element('race-status').textContent = 'Warped through a portal'
      }
    }
  }
  race.effectAt = time
}

function tick(now: number) {
  if (!race) return
  if (race.finishedAt !== undefined) {
    const finishAge = now - race.finishedAt
    raceFrame(race, race.segments.at(-1)?.end ?? 0, {finishAge})
    if (finishAge < 510) race.animation = requestAnimationFrame(tick)
    return
  }

  if (race.startsAt === undefined) advanceCountdown(race, now)
  if (race.startsAt === undefined) {
    race.animation = requestAnimationFrame(tick)
    return
  }

  const elapsed = Math.max(0, Math.floor(now - race.startsAt))
  flushQueued(race, Math.min(elapsed, MAX_TIME_MS))
  const atExit = race.runner.cell === race.maze.exit
  const lastEnd = race.segments.at(-1)?.end ?? 0
  const time = atExit ? Math.min(elapsed, lastEnd) : elapsed
  playElementEffects(race, time)
  const label = timeText(Math.max(0, time - race.bonusMs))
  const text = timer.firstChild
  if (text && text.textContent !== label) text.textContent = label

  const finished = race.ghosts.filter(ghost => time >= ghost.elapsedMs).length
  const field = !race.ghosts.length
    ? 'Solo run'
    : finished
      ? `${finished}/${race.ghosts.length} finished`
      : `${race.ghosts.length} ghosts racing`
  if (element('race-field').textContent !== field)
    element('race-field').textContent = field
  updatePass(race, time)
  raceFrame(race, time)

  if (atExit && lastEnd <= MAX_TIME_MS && elapsed >= lastEnd) {
    race.finishedAt = now
    setDirectionControls(true)
    if (!reducedMotion.matches) race.animation = requestAnimationFrame(tick)
    void saveRace(race, true)
  } else if (elapsed >= MAX_TIME_MS) {
    void returnHome().then(() => setNotice('Run timed out.'))
  } else {
    race.animation = requestAnimationFrame(tick)
  }
}

function finishTour(completed: Race, log: string): RunResult {
  const {timeMs, segments} = replayRun(completed.maze, log)
  const trapCost = costliestTrap(completed.maze, segments)
  const personalBest = !guestBest || timeMs < guestBest.timeMs
  if (personalBest) guestBest = {name: 'Your PB', personal: true, timeMs, log}
  return {
    attemptId: completed.attemptId,
    date: today.date,
    mode: 'practice',
    timeMs,
    ...(trapCost && {trapCost}),
    personalBest,
    rank: 0,
    total: today.community.total,
    streak: 0,
    raced: completed.ghosts.length,
    beaten: completed.ghosts
      .filter(ghost => ghost.timeMs > timeMs)
      .map(({name, personal, self, fieldIndex}) => ({
        name,
        personal,
        self,
        fieldIndex,
      })),
  }
}

async function saveRace(completed: Race, fresh = false) {
  retry.hidden = true
  setNotice('')
  leave.disabled = true
  element('race-field-label').textContent = 'Finish'
  element('race-field').textContent = 'Maze cleared'
  element('race-status').textContent = 'Maze cleared'
  if (fresh) {
    sound.play('finish')
    vibrate([20, 30, 30])
  }
  try {
    const {mode, attemptId, steps} = completed
    const log = encodeLog(steps)
    const [result] = await Promise.all([
      completed.guest
        ? finishTour(completed, log)
        : submitResult({mode, attemptId, log}),
      new Promise(resolve =>
        setTimeout(resolve, fresh && !reducedMotion.matches ? 500 : 0),
      ),
    ])
    if (race !== completed) return
    if (mode === 'ranked' && today.user) {
      today = {
        ...today,
        maze: completed.maze,
        rankedStatus: 'finished',
        rankedResult: result,
        rankedReplay: log,
      }
      setTrapAccess(result.trapAccess)
    }
    race = undefined
    showResult(result, completed.maze, log, {fresh: true})
  } catch (error) {
    leave.disabled = false
    retry.textContent = 'Retry saving run'
    retry.hidden = completed.guest
    setNotice(error instanceof Error ? error.message : 'Something went wrong.')
  }
}

function animateReplay() {
  if (!finishReplay || !replayBoard) return
  cancelAnimationFrame(replayFrame)
  const {segments, elapsedMs} = finishReplay
  const renderer = replayBoard
  const from = Math.max(0, elapsedMs - 1050)
  const reduced = reducedMotion.matches
  const start = performance.now()
  function frame(now: number) {
    const age = Math.max(0, now - start)
    const time = Math.min(elapsedMs, from + age)
    renderer.draw({
      time,
      segments,
      ghosts: [],
      reduced,
      finishAge: age - (elapsedMs - from),
    })
    if (age < elapsedMs - from + (reduced ? 0 : 550))
      replayFrame = requestAnimationFrame(frame)
  }
  replayFrame = requestAnimationFrame(frame)
}

function showResult(
  result: RunResult,
  maze: Maze,
  log: string | null,
  {focus = true, fresh = false}: ResultOptions = {},
) {
  const isRanked = result.mode === 'ranked'
  const guest = !today.user
  const training = result.training === true
  const nextPracticeIsTraining = today.date >= utcDate()
  const ghostLine = ghostResultLine(result)
  shownResult = result
  setScreen('result')
  element('result-mode').textContent = isRanked
    ? 'Ranked'
    : guest
      ? 'Tour'
      : 'Practice'
  const finish = element('finish-time')
  timeWithUnit(finish, result.timeMs)
  finish.classList.toggle('long', result.timeMs >= 100000)
  element('best-note').textContent = result.personalBest
    ? isRanked || guest
      ? '✦ Personal best'
      : '✦ Faster than your ranked run'
    : training
      ? 'Training maze'
      : maze.name
  element('rank-label').textContent =
    isRanked || guest ? 'Community rank' : 'Practice pace'
  withSmall(
    element('result-rank'),
    result.rank ? `#${result.rank}` : '—',
    result.rank ? `of ${result.total}` : '',
  )
  withSmall(
    element('result-streak'),
    String(result.streak),
    result.streak === 1 ? 'day' : 'days',
  )
  const crown = element('result-crown')
  const crownLine = crownResultLine(result)
  crown.textContent = crownLine
  crown.hidden = !crownLine
  crown.classList.toggle('crown-taken', fresh && result.crown?.kind === 'taken')
  const trap = element('result-trap')
  trap.textContent = trapCostLine(result)
  trap.hidden = !trap.textContent
  element('ghost-count').textContent = ghostLine
  const beaten = result.beaten.map(ghost => ({
    ...ghost,
    self: ghost.self ?? ghost.name === today.user?.name,
  }))
  ghostList(element('beaten-names'), beaten)
  element('beaten-names').hidden = !beaten.length
  element('ghost-meter').replaceChildren(
    ...Array.from({length: result.raced}, (_, index) => {
      const ghost = result.beaten[index]
      const pip = ghostIcon(ghost ? ghostColor(ghost, index) : undefined)
      pip.classList.toggle('beaten', Boolean(ghost))
      return pip
    }),
  )

  again.textContent = guest
    ? 'Tour again'
    : nextPracticeIsTraining
      ? 'New training maze'
      : isRanked
        ? 'Practice'
        : 'Practice again'
  home.textContent =
    !isRanked && today.rankedResult ? 'Ranked result' : 'Daily maze'
  shareFallback = guest
  share.disabled = false
  shareLabel.textContent = guest ? 'Copy for comments' : 'Post to comments'
  shareIcon.textContent = '↗'
  element('share-status').textContent = guest
    ? 'Copy a spoiler-free score for the daily thread.'
    : 'Posts a spoiler-free score from your Reddit account.'
  manualShare.hidden = true
  replayButton.hidden = !log
  cancelAnimationFrame(replayFrame)
  replayBoard?.disconnect()
  if (log) {
    finishReplay = replayRun(maze, log)
    replayBoard = createBoard(
      element('finish-replay', HTMLCanvasElement),
      maze,
      {preview: true, crop: false},
    )
    replayBoard.draw({
      time: finishReplay.elapsedMs,
      segments: finishReplay.segments,
      ghosts: [],
    })
    if (fresh && !reducedMotion.matches) animateReplay()
  }
  nextMazeClock()
  if (focus) element('result-title').focus({preventScroll: true})
}

async function copyShare(result: RunResult) {
  const shareText = resultShareText(result)
  try {
    await navigator.clipboard.writeText(shareText.rich)
    if (shownResult !== result || game.dataset.screen !== 'result') return
  } catch {
    if (shownResult !== result || game.dataset.screen !== 'result') return
    manualShare.value = shareText.plain
    manualShare.hidden = false
    manualShare.focus({preventScroll: true})
    manualShare.select()
    try {
      if (!document.execCommand('copy')) throw new Error('Copy unavailable')
      share.focus({preventScroll: true})
    } catch {
      shareLabel.textContent = 'Select result text'
      shareIcon.textContent = ''
      element('share-status').textContent =
        'Copy the selected text and paste it into a comment.'
      return
    }
  }
  manualShare.hidden = true
  shareLabel.textContent = 'Copied for comments'
  shareIcon.textContent = '✓'
  element('share-status').textContent =
    'Paste your score into the daily thread.'
}

async function shareScore(event: MouseEvent) {
  const result = shownResult
  if (shareFallback) {
    await copyShare(result)
    return
  }
  share.disabled = true
  try {
    const allowed = await canRunAsUser(event)
    if (shownResult !== result || game.dataset.screen !== 'result') return
    if (allowed) {
      const response = await postResult({
        mode: result.mode,
        attemptId: result.attemptId,
      })
      if (shownResult !== result || game.dataset.screen !== 'result') return
      if (response.status === 'posted') {
        shareLabel.textContent = 'Posted to comments'
        shareIcon.textContent = '✓'
        element('share-status').textContent =
          'Your score is in the daily thread.'
        return
      }
    }
  } catch {
    // Clipboard and selectable text remain available if posting fails.
  } finally {
    if (shownResult === result) share.disabled = false
  }
  if (shownResult !== result || game.dataset.screen !== 'result') return
  shareFallback = true
  await copyShare(result)
}

for (const control of controls) {
  control.addEventListener('click', () =>
    steer(Number(control.dataset.direction)),
  )
}

window.addEventListener('keydown', event => {
  const direction = keys.indexOf(event.key)
  if (
    game.dataset.screen !== 'race' ||
    direction === -1 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  )
    return
  event.preventDefault()
  if (!event.repeat) steer(direction)
})

canvas.addEventListener('pointerdown', event => {
  if (
    race?.startsAt === undefined ||
    race.finishedAt !== undefined ||
    !event.isPrimary ||
    event.button !== 0
  )
    return
  canvas.setPointerCapture(event.pointerId)
  gesture = {
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    moved: false,
  }
})

function handleSwipe(event: PointerEvent) {
  if (gesture?.id !== event.pointerId || gesture.moved) return
  const dx = event.clientX - gesture.x
  const dy = event.clientY - gesture.y
  const major = Math.max(Math.abs(dx), Math.abs(dy))
  const minor = Math.min(Math.abs(dx), Math.abs(dy))
  if (
    major < 11 ||
    (event.type === 'pointermove' && major < 24 && major < minor * 1.25)
  )
    return
  gesture.moved = true
  steer(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0)
}

canvas.addEventListener('pointermove', handleSwipe)
canvas.addEventListener('pointerup', handleSwipe)
canvas.addEventListener('lostpointercapture', event => {
  if (gesture?.id === event.pointerId) gesture = undefined
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden && race?.startsAt === undefined && race)
    race.phaseAt = null
  if (!document.hidden) nextMazeClock()
})
window.addEventListener('focus', () => {
  if (!today?.rankedResult || today.date !== utcDate() || changing || race)
    return
  const date = today.date
  void getToday()
    .then(data => {
      if (today.date === date && date === utcDate())
        setTrapAccess(data.trapAccess)
    })
    .catch(() => {})
})

ranked.addEventListener('click', () => {
  if (!today.user) showLoginPrompt()
  else if (today.rankedResult) void returnHome()
  else void startRace('ranked')
})
practice.addEventListener('click', () => void startRace('practice'))
again.addEventListener('click', () => void startRace('practice'))
leave.addEventListener('click', () => void returnHome())
home.addEventListener(
  'click',
  () =>
    void returnHome({
      lobby: shownResult.mode === 'ranked' || !today.rankedResult,
    }),
)
share.addEventListener('click', event => void shareScore(event))
replayButton.addEventListener('click', animateReplay)
retry.addEventListener('click', () => {
  if (race?.finishedAt !== undefined) void saveRace(race)
  else void load()
})
for (const link of [lobbyNext, resultNext]) {
  link.addEventListener('click', event => {
    event.preventDefault()
    navigateTo(link.href)
  })
}
setInterval(nextMazeClock, 1000)

async function load() {
  retry.hidden = true
  try {
    present(await getToday(), {focus: false})
  } catch (error) {
    setNotice(error instanceof Error ? error.message : 'Something went wrong.')
    retry.hidden = false
  }
}
void load()
