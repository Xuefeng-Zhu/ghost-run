const KEY = 'ghost-run:muted'
const effects = {
  countdown: [[392, 0, 0.085, 0.045]],
  go: [
    [523, 0, 0.12, 0.055],
    [784, 0.055, 0.14, 0.045],
  ],
  portal: [
    [740, 0, 0.12, 0.045, 310],
    [420, 0.045, 0.14, 0.032, 880],
  ],
  orb: [
    [784, 0, 0.12, 0.035],
    [1047, 0.04, 0.13, 0.028],
  ],
  key: [
    [440, 0, 0.09, 0.04],
    [660, 0.06, 0.17, 0.038],
  ],
  move: [[220, 0, 0.06, 0.023, 330]],
  wall: [[105, 0, 0.075, 0.038, 58]],
  pass: [
    [587, 0, 0.1, 0.045],
    [880, 0.07, 0.13, 0.035],
  ],
  finish: [
    [523, 0, 0.22, 0.06],
    [659, 0.085, 0.24, 0.05],
    [784, 0.17, 0.33, 0.045],
  ],
} satisfies Record<string, [number, number, number, number, number?][]>

export function createSound(button: HTMLButtonElement) {
  let audio: AudioContext | undefined
  let muted = false
  try {
    muted = localStorage.getItem(KEY) === 'true'
  } catch {}

  function updateButton() {
    button.setAttribute('aria-pressed', String(muted))
    button.title = muted ? 'Unmute sound' : 'Mute sound'
  }

  function unlock() {
    if (muted || document.hidden) return
    try {
      const Audio =
        window.AudioContext ||
        (window as Window & {webkitAudioContext?: typeof AudioContext})
          .webkitAudioContext
      if (!Audio) return
      audio ??= new Audio()
      if (audio.state === 'suspended') void audio.resume().catch(() => {})
    } catch {}
  }

  function play(effect: keyof typeof effects) {
    if (muted || document.hidden || audio?.state !== 'running') return
    const now = audio.currentTime
    for (const [frequency, offset, duration, volume, endFrequency] of effects[
      effect
    ]) {
      const start = now + offset
      const end = start + duration
      const oscillator = audio.createOscillator()
      const envelope = audio.createGain()
      oscillator.type = effect === 'wall' ? 'triangle' : 'sine'
      oscillator.frequency.setValueAtTime(frequency, start)
      if (endFrequency)
        oscillator.frequency.exponentialRampToValueAtTime(endFrequency, end)
      envelope.gain.setValueAtTime(0.001, start)
      envelope.gain.exponentialRampToValueAtTime(volume, start + 0.012)
      envelope.gain.exponentialRampToValueAtTime(0.001, end)
      oscillator.connect(envelope)
      envelope.connect(audio.destination)
      oscillator.start(start)
      oscillator.stop(end)
    }
  }

  button.addEventListener('click', () => {
    muted = !muted
    try {
      localStorage.setItem(KEY, String(muted))
    } catch {}
    updateButton()
    if (muted) void audio?.suspend().catch(() => {})
    else unlock()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void audio?.suspend().catch(() => {})
    else if (audio) unlock()
  })
  updateButton()
  return {unlock, play}
}
