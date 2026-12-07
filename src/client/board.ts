import type {Ghost, GhostLabel} from '../shared/api.ts'
import {DIRECTIONS, type Maze, move} from '../shared/maze.ts'
import {type Segment, segmentProgress} from '../shared/replay.ts'

type Point = {x: number; y: number}
type TrailPoint = Point & {at: number}
type VisibleGhost = {ghost: Ghost; point: Point; color: string}
export type RacingGhost = Ghost & {
  segments: Segment[]
  passed?: boolean
  wasAhead?: boolean
}
export type BoardFrame = {
  time: number
  segments: Segment[]
  ghosts: RacingGhost[]
  bump?: {at: number; direction: number}
  burst?: {at: number; color: string}
  finishAge?: number
  reduced?: boolean
  guide?: boolean
}

const GHOST_COLORS = [
  '#c5adff',
  '#77e8cf',
  '#ffad91',
  '#8bceff',
  '#ffabe1',
] as const
const PLAYER_COLOR = '#deff83'
const TRAIL_MS = 1050

export function ghostColor(ghost: GhostLabel, index: number) {
  return ghost.personal
    ? '#ffd483'
    : (GHOST_COLORS[(ghost.fieldIndex ?? index) % GHOST_COLORS.length] ??
        GHOST_COLORS[0])
}

export function ghostName(ghost: GhostLabel) {
  if (ghost.personal) return 'Your PB'
  if (ghost.self) return 'Your ranked ghost'
  return `@${ghost.name}`
}

function gridPoint(maze: Maze, index: number): Point {
  return {x: (index % maze.size) + 0.5, y: Math.floor(index / maze.size) + 0.5}
}

function trailAt(maze: Maze, segments: Segment[], time: number) {
  const points: TrailPoint[] = []
  let position = gridPoint(maze, maze.start)
  for (const segment of segments) {
    const {at, end, path} = segment
    if (at > time) break
    position = gridPoint(maze, path.at(-1) ?? path[1])
    if (end < time - TRAIL_MS) continue
    const stepMs = (end - at) / (path.length - 1)
    for (const [i, cellIndex] of path.entries()) {
      const stepAt = at + stepMs * i
      const point = gridPoint(maze, cellIndex)
      if (stepAt > time) {
        const before = gridPoint(maze, path[i - 1] ?? path[0])
        const progress = segmentProgress(segment, time) - (i - 1)
        position = {
          x: before.x + (point.x - before.x) * progress,
          y: before.y + (point.y - before.y) * progress,
        }
        points.push({...position, at: time})
        break
      }
      if (stepAt >= time - TRAIL_MS || stepAt + stepMs > time - TRAIL_MS) {
        points.push({...point, at: stepAt})
      }
    }
  }
  return {position, points}
}

function canvasContext(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is unavailable.')
  return ctx
}

export function createBoard(
  canvas: HTMLCanvasElement,
  maze: Maze,
  {preview = false, showPlayer = true} = {},
) {
  const ctx = canvasContext(canvas)
  const backdrop = document.createElement('canvas')
  const bg = canvasContext(backdrop)
  const viewCells = preview ? Math.min(5, maze.size) : maze.size
  const origin = maze.size - viewCells
  const inset = preview ? 2 : 10
  let width = 0
  let scale = 1
  let cell = 1
  let frame: BoardFrame = {time: 0, segments: [], ghosts: []}

  function coordinates({x, y}: Point) {
    return {x: inset + (x - origin) * cell, y: inset + (y - origin) * cell}
  }

  function marker(
    context: CanvasRenderingContext2D,
    index: number,
    exit: boolean,
  ) {
    const {x, y} = coordinates(gridPoint(maze, index))
    const radius = Math.min(cell * 0.25, 7.5)
    context.save()
    context.translate(x, y)
    if (exit) context.rotate(Math.PI / 4)
    context.lineWidth = preview ? 0.85 : 1.3
    context.fillStyle = exit ? '#d8ff7d26' : '#b6a5ee2d'
    context.strokeStyle = exit ? PLAYER_COLOR : '#a090c8'
    context.shadowBlur = exit && !preview ? 9 : 0
    context.shadowColor = PLAYER_COLOR
    if (exit) {
      context.fillRect(-radius, -radius, radius * 2, radius * 2)
      context.strokeRect(-radius, -radius, radius * 2, radius * 2)
      context.fillStyle = PLAYER_COLOR
      context.fillRect(-1.15, -1.15, 2.3, 2.3)
    } else {
      context.beginPath()
      context.arc(0, 0, radius * 1.45, 0, Math.PI * 2)
      context.fill()
      context.stroke()
    }
    context.restore()
  }

  function makeBackdrop() {
    bg.setTransform(scale, 0, 0, scale, 0, 0)
    const light = bg.createRadialGradient(
      width * 0.18,
      width * 0.16,
      0,
      width * 0.5,
      width * 0.42,
      width * 0.84,
    )
    light.addColorStop(0, '#2c2347')
    light.addColorStop(0.67, '#19152c')
    light.addColorStop(1, '#121121')
    bg.fillStyle = light
    bg.fillRect(0, 0, width, width)
    bg.fillStyle = '#ac99da36'
    bg.beginPath()
    for (let y = origin; y < maze.size; y++) {
      for (let x = origin; x < maze.size; x++) {
        const index = y * maze.size + x
        const {x: cx, y: cy} = coordinates(gridPoint(maze, index))
        if (!preview) bg.fillRect(cx, cy, 1, 1)
        const walls = [
          [
            [x, y],
            [x + 1, y],
          ],
          [
            [x + 1, y],
            [x + 1, y + 1],
          ],
          [
            [x, y + 1],
            [x + 1, y + 1],
          ],
          [
            [x, y],
            [x, y + 1],
          ],
        ] as const
        for (const [direction, [[ax, ay], [bx, by]]] of walls.entries()) {
          if (
            (direction === 0 && y > origin) ||
            (direction === 3 && x > origin)
          )
            continue
          if (move(maze, index, direction) >= 0) continue
          const a = coordinates({x: ax, y: ay})
          const b = coordinates({x: bx, y: by})
          bg.moveTo(a.x, a.y)
          bg.lineTo(b.x, b.y)
        }
      }
    }
    bg.lineCap = 'round'
    bg.lineJoin = 'round'
    bg.strokeStyle = '#3b3054'
    bg.lineWidth = preview ? 1.8 : 3
    bg.stroke()
    bg.strokeStyle = '#897aad'
    bg.lineWidth = preview ? 0.8 : 1.2
    bg.stroke()

    if (!preview) marker(bg, maze.start, false)
    marker(bg, maze.exit, true)
  }

  function drawTrail(
    points: TrailPoint[],
    time: number,
    color: string,
    isPlayer: boolean,
  ) {
    ctx.strokeStyle = color
    ctx.lineWidth = isPlayer ? (preview ? 1.5 : 2.5) : 1.65
    ctx.lineCap = 'round'
    let previous = points[0]
    if (!previous) return
    for (const point of points.slice(1)) {
      const from = coordinates(previous)
      const to = coordinates(point)
      previous = point
      const life = Math.max(0, 1 - (time - point.at) / TRAIL_MS)
      ctx.globalAlpha = (isPlayer ? 0.7 : 0.49) * life * life
      ctx.beginPath()
      ctx.moveTo(from.x, from.y)
      ctx.lineTo(to.x, to.y)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }

  function paintPlayer({x, y}: Point) {
    const radius = Math.min(cell * 0.28, 6.2)
    ctx.save()
    ctx.fillStyle = PLAYER_COLOR
    ctx.shadowColor = PLAYER_COLOR
    ctx.shadowBlur = preview ? 4 : 13
    ctx.beginPath()
    ctx.arc(x, y, Math.max(1.8, radius), 0, 2 * Math.PI)
    ctx.fill()
    ctx.shadowBlur = 0
    ctx.fillStyle = '#f8ffe3'
    ctx.beginPath()
    ctx.arc(x, y, Math.max(0.8, radius * 0.36), 0, 2 * Math.PI)
    ctx.fill()
    ctx.restore()
  }

  function paintGhost({x, y}: Point, color: string) {
    const r = Math.min(5, cell * 0.32)
    ctx.save()
    ctx.translate(x, y)
    ctx.fillStyle = color
    ctx.shadowColor = color
    ctx.shadowBlur = 5
    ctx.beginPath()
    ctx.moveTo(-r, r * 0.8)
    ctx.lineTo(-r, -r * 0.05)
    ctx.bezierCurveTo(-r, -r * 1.36, r, -r * 1.36, r, -r * 0.05)
    ctx.lineTo(r, r * 0.8)
    ctx.lineTo(r * 0.48, r * 0.53)
    ctx.lineTo(0, r * 0.8)
    ctx.lineTo(-r * 0.48, r * 0.53)
    ctx.closePath()
    ctx.fill()
    ctx.shadowBlur = 0
    ctx.fillStyle = '#20182e'
    for (const side of [-1, 1]) {
      ctx.beginPath()
      ctx.arc(
        side * r * 0.34,
        -r * 0.19,
        Math.max(0.55, r * 0.15),
        0,
        2 * Math.PI,
      )
      ctx.fill()
    }
    ctx.restore()
  }

  function drawLabels(
    ghosts: VisibleGhost[],
    player: Point,
    exit: Point,
    guide?: boolean,
  ) {
    const around = ({x, y}: Point, padding: number) => ({
      x: x - padding,
      y: y - padding,
      w: 2 * padding,
      h: 2 * padding,
    })
    const occupied = [
      around(player, 9),
      around(exit, 10),
      ...ghosts.map(({point}) => around(point, 6)),
    ]
    if (guide) occupied.push({x: player.x + 9, y: player.y - 12, w: 79, h: 24})
    const distance = ({point}: VisibleGhost) =>
      Math.hypot(player.x - point.x, player.y - point.y)
    const candidates = [...ghosts].sort((a, b) => distance(a) - distance(b))
    let placed = 0
    ctx.font = `600 ${width < 245 ? 9 : 10}px ui-monospace, monospace`
    ctx.textBaseline = 'middle'
    for (const {ghost, point, color} of candidates) {
      if (placed >= (width < 290 ? 2 : 3)) break
      const label = ghost.personal ? 'PB ghost' : ghostName(ghost)
      const w = Math.ceil(ctx.measureText(label).width) + 10
      const h = 15
      const sides =
        point.x < width * 0.54
          ? [point.x + 8, point.x - w - 8]
          : [point.x - w - 8, point.x + 8]
      let box
      for (const offset of [0, -18, 18, -32, 32]) {
        for (const side of sides) {
          const x = Math.max(3, Math.min(width - w - 3, side))
          const y = Math.max(
            3,
            Math.min(width - h - 3, point.y - h / 2 + offset),
          )
          const intersects = occupied.some(
            other =>
              x < other.x + other.w + 2 &&
              x + w + 2 > other.x &&
              y < other.y + other.h + 2 &&
              y + h + 2 > other.y,
          )
          if (intersects) continue
          box = {x, y, w, h}
          break
        }
        if (box) break
      }
      if (!box) continue
      placed++
      occupied.push(box)
      const nearX = Math.max(box.x, Math.min(box.x + w, point.x))
      const nearY = Math.max(box.y, Math.min(box.y + h, point.y))
      ctx.strokeStyle = `${color}96`
      ctx.lineWidth = 0.8
      ctx.beginPath()
      ctx.moveTo(point.x, point.y)
      ctx.lineTo(nearX, nearY)
      ctx.stroke()
      ctx.beginPath()
      ctx.roundRect(box.x, box.y, w, h, 4)
      ctx.fillStyle = '#161024f2'
      ctx.fill()
      ctx.fillStyle = color
      ctx.fillText(label, box.x + 5, box.y + h / 2 + 0.5)
    }
  }

  function paintBurst(
    point: Point,
    age: number,
    color: string,
    finish: boolean,
  ) {
    if (age < 0 || age > 550) return
    const progress = age / 550
    const spread = 1 - (1 - progress) ** 3
    const count = finish ? 18 : 6
    ctx.save()
    ctx.fillStyle = ctx.strokeStyle = color
    ctx.globalAlpha = (1 - progress) * 0.82
    if (finish) {
      const radius = Math.min(30, width - point.x - 2, width - point.y - 2)
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(point.x, point.y, 4 + spread * (radius - 4), 0, Math.PI * 2)
      ctx.stroke()
    }
    for (let i = 0; i < count; i++) {
      const angle = 2.39996 * i
      const distance =
        3 + spread * ((finish ? 15 : 8) + (i % 5) * (finish ? 4 : 2))
      const x = point.x + Math.cos(angle) * distance
      const y = point.y + Math.sin(angle) * distance
      if (x >= 1 && x <= width - 3 && y >= 1 && y <= width - 3)
        ctx.fillRect(x, y, 2, 2)
    }
    ctx.restore()
  }

  function paint() {
    if (!width) return
    const {time, segments, ghosts, bump, burst, finishAge, reduced, guide} =
      frame
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    ctx.drawImage(backdrop, 0, 0, width, width)
    const visibleGhosts: VisibleGhost[] = []
    for (const [index, ghost] of ghosts.entries()) {
      if (time < (ghost.segments[0]?.at ?? 0) || time > ghost.timeMs + TRAIL_MS)
        continue
      const {position, points} = trailAt(maze, ghost.segments, time)
      const color = ghostColor(ghost, index)
      if (!reduced) drawTrail(points, time, color, false)
      if (time < ghost.timeMs)
        visibleGhosts.push({ghost, point: coordinates(position), color})
    }

    const {position, points} = trailAt(maze, segments, time)
    if (!reduced || preview) drawTrail(points, time, PLAYER_COLOR, true)
    for (const {point, color} of visibleGhosts) paintGhost(point, color)
    const player = coordinates(position)
    if (!reduced && bump && time - bump.at < 145) {
      const strength = Math.sin((Math.PI * Math.max(0, time - bump.at)) / 145)
      const delta = DIRECTIONS[bump.direction]
      if (delta) {
        player.x += delta.x * 3 * strength
        player.y += delta.y * 3 * strength
      }
    }
    const exit = coordinates(gridPoint(maze, maze.exit))
    if (!reduced && burst)
      paintBurst(player, time - burst.at, burst.color, false)
    if (!reduced && finishAge !== undefined)
      paintBurst(exit, finishAge, PLAYER_COLOR, true)
    drawLabels(visibleGhosts, player, exit, guide)
    if (showPlayer) paintPlayer(player)
  }

  function resize() {
    const size = canvas.getBoundingClientRect().width
    if (!size) return
    const backingSize = Math.round(
      size * Math.min(window.devicePixelRatio || 1, 3),
    )
    if (size === width && canvas.width === backingSize) return
    width = size
    scale = backingSize / width
    cell = (width - inset * 2) / viewCells
    canvas.width = backingSize
    canvas.height = backingSize
    backdrop.width = backingSize
    backdrop.height = backingSize
    if (!preview) {
      const start = coordinates(gridPoint(maze, maze.start))
      canvas.parentElement?.style.setProperty('--start-x', `${start.x}px`)
      canvas.parentElement?.style.setProperty('--start-y', `${start.y}px`)
      canvas
        .closest<HTMLElement>('.game')
        ?.style.setProperty('--board-width', `${width + 2}px`)
    }
    makeBackdrop()
    paint()
  }

  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()

  return {
    draw(nextFrame: BoardFrame) {
      frame = nextFrame
      paint()
    },
    disconnect() {
      observer.disconnect()
    },
  }
}
