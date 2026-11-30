import { useEffect, useRef } from 'react'

/** Everything the preview plays goes through one bus, so the meter hears the final mix. */
interface Bus { input: GainNode; left: AnalyserNode; right: AnalyserNode }
const buses = new WeakMap<AudioContext, Bus>()

export function masterBus(ctx: AudioContext): GainNode {
  let b = buses.get(ctx)
  if (!b) {
    const input = ctx.createGain()
    const split = ctx.createChannelSplitter(2)
    const mk = () => { const a = ctx.createAnalyser(); a.fftSize = 2048; a.smoothingTimeConstant = 0; return a }
    b = { input, left: mk(), right: mk() }
    input.channelCount = 2; input.channelCountMode = 'explicit'
    input.connect(ctx.destination)
    input.connect(split)
    split.connect(b.left, 0)
    split.connect(b.right, 1)
    buses.set(ctx, b)
  }
  return b.input
}

const FLOOR = -60
const TICKS = [0, -6, -12, -18, -24, -36, -48, -60]
const dbOf = (buf: Float32Array<ArrayBuffer>) => {
  let peak = 0
  for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > peak) peak = v }
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity
}

/** Left/right peak meter with peak hold and a clip light, like an editor's audio meter. */
export function AudioMeter({ ctx, playing }: { ctx: () => AudioContext | null; playing: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = canvas.current
    if (!cv) return
    const level = [FLOOR, FLOOR], hold = [FLOOR, FLOOR], holdAt = [0, 0], clipAt = [0, 0]
    const buf = new Float32Array(2048)
    let raf = 0
    const draw = () => {
      const c = ctx()
      const b = c ? buses.get(c) : undefined
      const now = performance.now()
      ;[b?.left, b?.right].forEach((an, i) => {
        let db = FLOOR
        if (an && playing) { an.getFloatTimeDomainData(buf); db = Math.max(FLOOR, dbOf(buf)) }
        if (db >= -0.1) clipAt[i] = now
        // fast attack, smooth fall (about 20 dB a second)
        level[i] = db > level[i] ? db : Math.max(db, level[i] - 0.33)
        if (level[i] >= hold[i] || now - holdAt[i] > 1500) { hold[i] = level[i]; holdAt[i] = now }
      })
      const dpr = window.devicePixelRatio || 1
      const W = cv.clientWidth, H = cv.clientHeight
      if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr }
      const g = cv.getContext('2d')!
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, W, H)
      const top = 12, bottom = H - 4, h = bottom - top
      const y = (db: number) => top + (1 - (Math.max(FLOOR, Math.min(0, db)) - FLOOR) / -FLOOR) * h
      const barW = 7, x0 = W - 2 * barW - 4
      g.font = '9px system-ui, sans-serif'; g.fillStyle = 'rgba(160,168,180,.8)'; g.textAlign = 'right'; g.textBaseline = 'middle'
      for (const t of TICKS) g.fillText(String(t), x0 - 3, y(t))
      for (let i = 0; i < 2; i++) {
        const x = x0 + i * (barW + 2)
        g.fillStyle = '#15181e'; g.fillRect(x, top, barW, h)
        const grad = g.createLinearGradient(0, bottom, 0, top)
        grad.addColorStop(0, '#3fbf86'); grad.addColorStop(0.7, '#c6ff3d'); grad.addColorStop(0.88, '#ffb020'); grad.addColorStop(1, '#ff4d4d')
        g.fillStyle = grad
        const yl = y(level[i]); g.fillRect(x, yl, barW, bottom - yl)
        if (hold[i] > FLOOR + 1) { g.fillStyle = hold[i] > -6 ? '#ff4d4d' : '#e8ecf2'; g.fillRect(x, y(hold[i]) - 1, barW, 2) }
        g.fillStyle = now - clipAt[i] < 2000 ? '#ff4d4d' : '#2a2f38'; g.fillRect(x, 2, barW, 6)
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [ctx, playing])
  return <canvas ref={canvas} className="audio-meter" title="Audio level (peak, dBFS). The red light at the top means the sound clipped." />
}
