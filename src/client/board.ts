import type {Ghost, GhostLabel} from '../shared/api.ts'
import {ELEMENT_INFO, type Tile} from '../shared/elements.ts'
import {DIRECTIONS, type Maze, move} from '../shared/maze.ts'
import {
  type Segment,
  segmentArrival,
  segmentProgress,
} from '../shared/replay.ts'
import type {DailyQuirk} from './quirks.ts'

type Point = {x: number; y: number}
type Box = Point & {w: number; h: number}
type TrapTag = {point: Point; name: string; alpha: number}
type TrailPoint = Point & {at: number; warp?: boolean}
type VisibleGhost = {ghost: Ghost; point: Point; color: string}
export type RacingGhost = Ghost & {
  segments: Segment[]
  elapsedMs: number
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
const CROWN_COLOR = '#ffc852'
const TRAIL_MS = 1050
const FOG_RADIUS = 3.25
const LIGHT_RADIUS = 2
const TILE_RADIUS = 10
const DARK = '#0d0b16'

export function ghostColor(ghost: GhostLabel, index: number) {
  if (ghost.crown) return CROWN_COLOR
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
  const collected = new Set<number>()
  const warps: {from: number; to: number; at: number}[] = []
  let key = false
  let position = gridPoint(maze, maze.start)
  for (const segment of segments) {
    const {at, end, path, arrivals} = segment
    if (at > time) break
    position = gridPoint(maze, path.at(-1) ?? path[1])
    for (const [index, arrival] of (arrivals ?? []).entries()) {
      if (arrival.at > time) break
      const cell = path[index + 1]
      if (cell === undefined) continue
      if (arrival.effect === 'key') key = true
      if (arrival.effect === 'orb' || arrival.effect === 'key')
        collected.add(cell)
      const from = path[index]
      if (
        arrival.effect === 'portal' &&
        from !== undefined &&
        time - arrival.at < 180
      )
        warps.push({from, to: cell, at: arrival.at})
    }
    if (end < time - TRAIL_MS) continue
    const progress = segmentProgress(segment, time)
    for (const [i, cellIndex] of path.entries()) {
      const stepAt = segmentArrival(segment, i)
      const point = gridPoint(maze, cellIndex)
      if (stepAt > time) {
        const before = gridPoint(maze, path[i - 1] ?? path[0])
        const fraction = progress - (i - 1)
        position = {
          x: before.x + (point.x - before.x) * fraction,
          y: before.y + (point.y - before.y) * fraction,
        }
        points.push({...position, at: time})
        break
      }
      if (
        stepAt >= time - TRAIL_MS ||
        segmentArrival(segment, i + 1) > time - TRAIL_MS
      ) {
        points.push({
          ...point,
          at: stepAt,
          warp: arrivals?.[i - 1]?.effect === 'portal',
        })
      }
    }
  }
  return {position, points, collected, key, warps}
}

function canvasContext(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is unavailable.')
  return ctx
}

function paintTile(
  ctx: CanvasRenderingContext2D,
  tile: Tile,
  {x, y}: Point,
  radius: number,
  time = 0,
  key = false,
) {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(radius, radius)
  ctx.lineWidth = 0.14
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const {kind} = tile
  const ink =
    ELEMENT_INFO[kind === 'key' || kind === 'gate' ? 'lock' : kind].color
  ctx.strokeStyle = ctx.fillStyle = ink

  if (kind === 'portal') {
    const color =
      ['#bd9bff', '#64e1ff', '#ff8bcc', '#f7ba70', '#a2e994', '#f1ef86'][
        tile.group
      ] ?? ink
    ctx.fillStyle = `${color}43`
    ctx.beginPath()
    ctx.arc(0, 0, 0.86, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = ctx.fillStyle = color
    ctx.beginPath()
    for (let step = 0; step <= 28; step++) {
      const angle = step * 0.24
      const r = 0.11 + step * 0.026
      ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r)
    }
    ctx.stroke()
    const dots = tile.group % 3
    for (let dot = 0; dot <= dots; dot++)
      ctx.fillRect((dot - dots / 2) * 0.3 - 0.07, 0.79, 0.14, 0.13)
  } else if (kind === 'mud') {
    ctx.fillStyle = '#8a5037'
    ctx.beginPath()
    ctx.roundRect(-0.93, -0.86, 1.86, 1.72, 0.34)
    ctx.fill()
    ctx.fillStyle = ink
    for (const [px, py] of [
      [-0.55, -0.46],
      [0.26, -0.62],
      [-0.15, -0.07],
      [0.59, 0.09],
      [-0.58, 0.48],
      [0.19, 0.46],
    ])
      ctx.fillRect(px ?? 0, py ?? 0, 0.19, 0.16)
  } else if (kind === 'ice' || kind === 'orb') {
    const orb = kind === 'orb'
    ctx.beginPath()
    for (let point = 0; point < 8; point++) {
      const angle = (point * Math.PI) / 4 - Math.PI / 2
      const r = point % 2 === 0 ? 0.88 : orb ? 0.29 : 0.42
      ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r)
    }
    ctx.closePath()
    ctx.fillStyle = orb ? ink : '#64c7f269'
    ctx.fill()
    ctx.stroke()
    if (!orb) {
      ctx.beginPath()
      ctx.moveTo(-0.43, 0)
      ctx.lineTo(0.43, 0)
      ctx.moveTo(0, -0.54)
      ctx.lineTo(0, 0.54)
      ctx.stroke()
    }
  } else if (kind === 'key') {
    ctx.beginPath()
    ctx.arc(-0.42, 0, 0.32, 0, Math.PI * 2)
    ctx.moveTo(-0.1, 0)
    ctx.lineTo(0.8, 0)
    ctx.lineTo(0.8, 0.32)
    ctx.moveTo(0.47, 0)
    ctx.lineTo(0.47, 0.25)
    ctx.stroke()
  } else if (kind === 'gate') {
    ctx.strokeRect(-0.76, -0.76, 1.52, 1.52)
    if (!key) {
      ctx.lineWidth = 0.22
      for (const bar of [-0.37, 0, 0.37]) {
        ctx.beginPath()
        ctx.moveTo(bar, -0.68)
        ctx.lineTo(bar, 0.68)
        ctx.stroke()
      }
    } else {
      ctx.globalAlpha *= 0.62
      ctx.fillRect(-0.64, -0.64, 0.21, 1.28)
    }
  } else {
    const boost = kind === 'boost'
    if (boost) {
      ctx.fillStyle = `rgba(153, 243, 77, ${0.26 + 0.12 * Math.sin(time / 115)})`
      ctx.beginPath()
      ctx.roundRect(-0.9, -0.75, 1.8, 1.5, 0.25)
      ctx.fill()
      ctx.rotate(Math.PI / 2)
    } else if (kind === 'oneWay' || kind === 'conveyor') {
      ctx.rotate((tile.direction * Math.PI) / 2)
    }
    ctx.lineWidth = 0.19
    ctx.beginPath()
    if (kind === 'oneWay') {
      ctx.moveTo(0, -0.61)
      ctx.lineTo(0, 0.72)
    }
    for (const offset of kind === 'oneWay' ? [-0.3] : [-0.39, 0.29]) {
      ctx.moveTo(-0.5, offset + 0.26)
      ctx.lineTo(0, offset - 0.25)
      ctx.lineTo(0.5, offset + 0.26)
    }
    if (kind === 'conveyor') {
      ctx.moveTo(-0.65, 0.84)
      ctx.lineTo(0.65, 0.84)
    }
    ctx.stroke()
  }
  ctx.restore()
}

export function drawTileIcon(canvas: HTMLCanvasElement, tile: Tile) {
  const size = 24
  const backingSize = Math.round(
    size * Math.min(window.devicePixelRatio || 1, 3),
  )
  canvas.style.width = canvas.style.height = `${size}px`
  canvas.width = canvas.height = backingSize
  const ctx = canvasContext(canvas)
  const scale = backingSize / size
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  paintTile(ctx, tile, {x: size / 2, y: size / 2}, TILE_RADIUS)
}

export function createBoard(
  canvas: HTMLCanvasElement,
  maze: Maze,
  {
    preview = false,
    crop = preview,
    showPlayer = true,
    quirk,
  }: {
    preview?: boolean
    crop?: boolean
    showPlayer?: boolean
    quirk?: DailyQuirk
  } = {},
) {
  const ctx = canvasContext(canvas)
  const backdrop = document.createElement('canvas')
  const bg = canvasContext(backdrop)
  const viewCells = crop ? Math.min(5, maze.size) : maze.size
  const origin = maze.size - viewCells
  const inset = preview ? 2 : 10
  const fog = quirk?.kind === 'fog' ? new Uint8Array(maze.size ** 2) : undefined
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
  }

  function paintFog(cells: Uint8Array, player: Point) {
    ctx.fillStyle = DARK
    ctx.fillRect(0, 0, width, width)
    for (const [index, state] of cells.entries()) {
      const {x, y} = gridPoint(maze, index)
      cells[index] =
        Math.hypot(player.x - x, player.y - y) <= FOG_RADIUS
          ? 2
          : Number(state > 0)
    }
    // Include lit cells in the dim pass so the edge between the two has no gaps.
    for (const threshold of [1, 2]) {
      ctx.save()
      ctx.beginPath()
      for (const [index, state] of cells.entries()) {
        if (state < threshold) continue
        const {x, y} = coordinates(gridPoint(maze, index))
        ctx.rect(x - cell / 2, y - cell / 2, cell, cell)
      }
      ctx.clip()
      ctx.globalAlpha = threshold === 1 ? 0.32 : 1
      ctx.drawImage(backdrop, 0, 0, width, width)
      ctx.restore()
    }
  }

  function paintLight(player: Point) {
    const {x, y} = coordinates(player)
    const shade = ctx.createRadialGradient(
      x,
      y,
      cell * 0.55,
      x,
      y,
      cell * LIGHT_RADIUS,
    )
    shade.addColorStop(0, '#0d0b1600')
    shade.addColorStop(1, DARK)
    ctx.fillStyle = shade
    ctx.fillRect(0, 0, width, width)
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
      if (point.warp) continue
      const life = Math.max(0, 1 - (time - point.at) / TRAIL_MS)
      ctx.globalAlpha = (isPlayer ? 0.7 : 0.49) * life * life
      ctx.beginPath()
      ctx.moveTo(from.x, from.y)
      ctx.lineTo(to.x, to.y)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }

  const tiles = Object.entries(maze.elements ?? {}).map(([index, tile]) => ({
    index: Number(index),
    tile,
  }))
  const signatures = new Map(
    maze.traps?.flatMap(({cells, name}) =>
      cells.map(cell => [cell, name] as const),
    ),
  )

  function paintTrapTags(tags: TrapTag[]) {
    if (!tags.length) return
    const boxes: Box[] = []
    ctx.save()
    ctx.font = '650 9px ui-monospace, monospace'
    ctx.textBaseline = 'middle'
    for (const {
      point: {x, y},
      name,
      alpha,
    } of tags) {
      const label = `u/${name}`
      const w = Math.min(width - 4, Math.ceil(ctx.measureText(label).width) + 8)
      const h = 13
      const left = Math.max(2, Math.min(width - w - 2, x - w / 2))
      const gap = Math.min(12, cell / 2)
      const top =
        [y + gap, y - gap - h, y + gap + h + 2, y - gap - 2 * h - 2]
          .map(value => Math.max(2, Math.min(width - h - 2, value)))
          .find(value =>
            boxes.every(
              box =>
                left >= box.x + box.w + 2 ||
                left + w + 2 <= box.x ||
                value >= box.y + box.h + 2 ||
                value + h + 2 <= box.y,
            ),
          ) ?? Math.max(2, Math.min(width - h - 2, y + gap))
      boxes.push({x: left, y: top, w, h})
      ctx.globalAlpha = alpha
      ctx.strokeStyle = '#d8b6ff'
      ctx.lineWidth = 0.7
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x, top > y ? top : top + h)
      ctx.stroke()
      ctx.fillStyle = '#211735'
      ctx.beginPath()
      ctx.roundRect(left, top, w, h, 3)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = '#f2ddff'
      ctx.fillText(label, left + 4, top + h / 2 + 0.5, w - 8)
    }
    ctx.restore()
  }

  function paintWarps(
    warps: ReturnType<typeof trailAt>['warps'],
    time: number,
    color: string,
  ) {
    for (const warp of warps) {
      const age = time - warp.at
      if (age >= 180) continue
      ctx.save()
      ctx.strokeStyle = color
      ctx.lineWidth = 1.6
      ctx.globalAlpha = 0.82 * (1 - age / 180)
      for (const index of [warp.from, warp.to]) {
        const {x, y} = coordinates(gridPoint(maze, index))
        ctx.beginPath()
        ctx.arc(x, y, cell * (0.24 + age / 270), 0, 2 * Math.PI)
        ctx.stroke()
      }
      ctx.restore()
    }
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

  function paintGhostGlow({x, y}: Point, color: string) {
    const r = Math.min(12, cell * 0.65)
    const glow = ctx.createRadialGradient(x, y, 0, x, y, r)
    glow.addColorStop(0, `${color}a0`)
    glow.addColorStop(1, `${color}00`)
    ctx.fillStyle = glow
    ctx.fillRect(x - r, y - r, r * 2, r * 2)
  }

  function paintCrown({x, y}: Point, faint = false) {
    const r = Math.min(5, cell * 0.32)
    ctx.save()
    ctx.translate(x, y - r * 1.22)
    ctx.fillStyle = CROWN_COLOR
    ctx.globalAlpha = faint ? 0.55 : 1
    ctx.beginPath()
    ctx.moveTo(-r * 0.65, 0)
    ctx.lineTo(-r * 0.88, -r * 0.8)
    ctx.lineTo(-r * 0.37, -r * 0.48)
    ctx.lineTo(0, -r)
    ctx.lineTo(r * 0.37, -r * 0.48)
    ctx.lineTo(r * 0.88, -r * 0.8)
    ctx.lineTo(r * 0.65, 0)
    ctx.closePath()
    ctx.fill()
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
    const playerTrail = trailAt(maze, segments, time)
    const {position, points, warps} = playerTrail
    const fogCells = finishAge === undefined ? fog : undefined
    const lightsOut = finishAge === undefined && quirk?.kind === 'lightsOut'
    if (fogCells) paintFog(fogCells, position)
    else ctx.drawImage(backdrop, 0, 0, width, width)
    if (!crop) marker(ctx, maze.start, false)
    marker(ctx, maze.exit, true)
    if (lightsOut) paintLight(position)

    const tags: TrapTag[] = []
    for (const {index, tile} of tiles) {
      if (playerTrail.collected.has(index)) continue
      const fogState = fogCells?.[index]
      if (fogState === 0) continue
      const point = gridPoint(maze, index)
      if (point.x < origin || point.y < origin) continue
      const center = coordinates(point)
      if (lightsOut) {
        const distance = Math.hypot(point.x - position.x, point.y - position.y)
        ctx.globalAlpha = Math.max(0.24, 1 - distance / LIGHT_RADIUS)
      } else if (fogState === 1) ctx.globalAlpha = 0.32
      paintTile(
        ctx,
        tile,
        center,
        Math.min(TILE_RADIUS, cell * 0.43),
        reduced ? 0 : time,
        playerTrail.key,
      )
      const name = signatures.get(index)
      if (name) tags.push({point: center, name, alpha: ctx.globalAlpha})
      ctx.globalAlpha = 1
    }
    paintTrapTags(tags)
    const visibleGhosts: VisibleGhost[] = []
    const distantGhosts: VisibleGhost[] = []
    for (const [index, ghost] of ghosts.entries()) {
      if (
        (!ghost.crown && time < (ghost.segments[0]?.at ?? 0)) ||
        time > ghost.elapsedMs + TRAIL_MS
      )
        continue
      const {position, points, warps} = trailAt(maze, ghost.segments, time)
      const color = ghostColor(ghost, index)
      if (!reduced && !fogCells && !lightsOut) {
        drawTrail(points, time, color, false)
        paintWarps(warps, time, color)
      }
      if (time < ghost.elapsedMs) {
        const distance = Math.hypot(
          position.x - playerTrail.position.x,
          position.y - playerTrail.position.y,
        )
        const distant =
          (fogCells && distance > FOG_RADIUS) ||
          (lightsOut && distance > LIGHT_RADIUS)
        const ghostsInRange = distant ? distantGhosts : visibleGhosts
        ghostsInRange.push({ghost, point: coordinates(position), color})
      }
    }

    if (!reduced && !lightsOut) drawTrail(points, time, PLAYER_COLOR, true)
    if (!reduced && !lightsOut)
      paintWarps(warps, time + Math.max(0, finishAge ?? 0), '#e4c8ff')
    for (const {ghost, point, color} of distantGhosts) {
      paintGhostGlow(point, color)
      if (ghost.crown) paintCrown(point, true)
    }
    for (const {point, color} of visibleGhosts) paintGhost(point, color)
    for (const {ghost, point} of visibleGhosts) {
      if (ghost.crown) paintCrown(point)
    }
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
