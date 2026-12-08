const QUIRKS = {
  mirror: {
    kind: 'mirror',
    title: 'Monday quirk: Mirror',
    help: '← goes right. → goes left.',
  },
  fog: {
    kind: 'fog',
    title: 'Friday quirk: Fog',
    help: 'See three cells around you. Explored cells stay dim.',
  },
  lightsOut: {
    kind: 'lightsOut',
    title: 'Sunday quirk: Lights out',
    help: 'Your runner lights the way. Ghosts and tiles glow.',
  },
} as const

export type DailyQuirk = (typeof QUIRKS)[keyof typeof QUIRKS]

export function dailyQuirk(date: string): DailyQuirk | undefined {
  if (date < '2026-12-09') return
  switch (new Date(date).getUTCDay()) {
    case 1:
      return QUIRKS.mirror
    case 5:
      return QUIRKS.fog
    case 0:
      return QUIRKS.lightsOut
  }
}

// The same swap maps a physical input to movement and a legal move to its hint.
export function quirkDirection(direction: number, quirk?: DailyQuirk) {
  return quirk?.kind === 'mirror' && (direction === 1 || direction === 3)
    ? 4 - direction
    : direction
}
