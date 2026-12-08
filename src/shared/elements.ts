export type Tile =
  | {kind: 'portal'; to: number; group: number}
  | {kind: 'orb'; bit: number}
  | {kind: 'oneWay' | 'conveyor'; direction: number}
  | {kind: 'mud' | 'boost' | 'ice' | 'key' | 'gate'}

export const ORB_BONUS_MS = 300

export const ELEMENT_INFO = {
  portal: {
    name: 'portals',
    title: 'Portals',
    icon: '◎',
    color: '#c2a4ff',
    help: 'Warp to a matching pad.',
  },
  mud: {
    name: 'mud',
    title: 'Mud',
    icon: '▧',
    color: '#e6a572',
    help: 'Cross at half speed.',
  },
  boost: {
    name: 'boosts',
    title: 'Boosts',
    icon: '»',
    color: '#b8f775',
    help: 'Cross in 60% of the usual time.',
  },
  orb: {
    name: 'time orbs',
    title: 'Time orbs',
    icon: '✦',
    color: '#ffdc7c',
    help: 'Each takes 0.30 s off your time once.',
  },
  oneWay: {
    name: 'one-way arrows',
    title: 'One-way arrows',
    icon: '↑',
    color: '#ff98ae',
    help: 'Cross only in the arrow’s direction.',
  },
  lock: {
    name: 'key & gate',
    title: 'Key & gate',
    icon: '⚿',
    color: '#ffc26d',
    help: 'Find the key to open the shortcut.',
  },
  ice: {
    name: 'ice',
    title: 'Ice',
    icon: '❄',
    color: '#9ceaff',
    help: 'Slide one cell past the next junction if clear.',
  },
  conveyor: {
    name: 'conveyors',
    title: 'Conveyors',
    icon: '⇧',
    color: '#78e5cd',
    help: 'Push you one cell when you stop on them.',
  },
} as const

export type ElementKind = keyof typeof ELEMENT_INFO

type ElementPlan = {
  portals: number[]
  tiles: Partial<Record<Exclude<ElementKind, 'portal'>, number>>
}

const DAYS: ElementPlan[] = [
  {portals: [2, 2, 3], tiles: {mud: 5, boost: 5, orb: 3, ice: 2}},
  {portals: [2], tiles: {mud: 2, ice: 1}},
  {portals: [2], tiles: {boost: 2, orb: 1}},
  {portals: [3], tiles: {mud: 3, oneWay: 1, lock: 1}},
  {portals: [], tiles: {boost: 3, orb: 2, oneWay: 2, conveyor: 1}},
  {portals: [2, 2], tiles: {boost: 4, ice: 2, conveyor: 2}},
  {portals: [2, 3], tiles: {mud: 4, oneWay: 2, lock: 1}},
]

export function elementPlan(date: string) {
  const plan = DAYS[new Date(date).getUTCDay()]
  if (!plan) throw new Error('Invalid puzzle date.')
  return plan
}

export function elementKinds(date: string): ElementKind[] {
  const {portals, tiles} = elementPlan(date)
  return (Object.keys(ELEMENT_INFO) as ElementKind[]).filter(kind =>
    kind === 'portal' ? portals.length > 0 : Boolean(tiles[kind]),
  )
}
