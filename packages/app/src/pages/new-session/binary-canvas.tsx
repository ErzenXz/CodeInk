import { onCleanup, onMount } from "solid-js"

type Cell = {
  bit: 0 | 1
  energy: number
  lastFlip: number
}

const CELL_W = 24
const CELL_H = 26
const RADIUS = 155
const RADIUS_SQ = RADIUS * RADIUS
const DECAY = 0.91
const FLIP_COOLDOWN_MS = 140

function parseRgb(color: string): [number, number, number] {
  const match = color.match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/)
  if (!match) return [255, 255, 255]
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/**
 * Subtle, mouse-reactive binary (`0`/`1`) canvas background for the New Chat view.
 * Renders on a single `<canvas>` and pauses its rAF loop automatically when idle.
 */
export function BinaryCanvas(props: { host: () => HTMLElement | undefined }) {
  let canvas: HTMLCanvasElement | undefined

  onMount(() => {
    const el = canvas
    const host = props.host()
    if (!el || !host) return
    const ctx = el.getContext("2d")
    if (!ctx) return

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches

    let width = 0
    let height = 0
    let cols = 0
    let rows = 0
    let cells: Cell[] = []
    let rgb: [number, number, number] = [255, 255, 255]
    let raf = 0
    let pointerX = -9999
    let pointerY = -9999
    let pointerActive = false

    const readColor = () => {
      rgb = parseRgb(getComputedStyle(el).color)
    }

    const rebuildGrid = () => {
      const rect = host.getBoundingClientRect()
      width = Math.max(1, Math.floor(rect.width))
      height = Math.max(1, Math.floor(rect.height))
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      el.width = Math.floor(width * dpr)
      el.height = Math.floor(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

      cols = Math.ceil(width / CELL_W) + 1
      rows = Math.ceil(height / CELL_H) + 1
      const total = cols * rows
      cells = Array.from({ length: total }, (_, idx) => {
        // Deterministic-looking mixed binary distribution
        const hash = Math.sin(idx * 12.9898 + 78.233) * 43758.5453
        return {
          bit: hash - Math.floor(hash) > 0.5 ? 1 : 0,
          energy: 0,
          lastFlip: 0,
        }
      })
      readColor()
      draw(performance.now())
    }

    const draw = (now: number) => {
      raf = 0
      ctx.clearRect(0, 0, width, height)
      ctx.font = '500 11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
      ctx.textAlign = "center"
      ctx.textBaseline = "middle"

      const [r, g, b] = rgb
      const baseAlpha = 0.042
      const activeBoost = 0.28
      let needsNextFrame = false

      const offsetX = ((width - (cols - 1) * CELL_W) * 0.5) | 0
      const offsetY = ((height - (rows - 1) * CELL_H) * 0.5) | 0

      for (let row = 0; row < rows; row++) {
        const y = offsetY + row * CELL_H
        const dy = y - pointerY
        const dySq = dy * dy
        const rowIndex = row * cols

        for (let col = 0; col < cols; col++) {
          const x = offsetX + col * CELL_W
          const cell = cells[rowIndex + col]

          if (pointerActive && !reducedMotion && dySq < RADIUS_SQ) {
            const dx = x - pointerX
            const distSq = dx * dx + dySq
            if (distSq < RADIUS_SQ) {
              const dist = Math.sqrt(distSq)
              const t = 1 - dist / RADIUS
              const target = t * t
              if (target > cell.energy) {
                cell.energy = target
              }
              if (t > 0.35 && now - cell.lastFlip > FLIP_COOLDOWN_MS + dist * 1.1) {
                cell.bit = cell.bit === 0 ? 1 : 0
                cell.lastFlip = now
              }
            }
          }

          const alpha = baseAlpha + cell.energy * activeBoost
          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`
          ctx.fillText(cell.bit === 1 ? "1" : "0", x, y)

          if (cell.energy > 0.004) {
            cell.energy *= DECAY
            if (cell.energy < 0.004) cell.energy = 0
            else needsNextFrame = true
          }
        }
      }

      if (needsNextFrame && !reducedMotion) {
        raf = requestAnimationFrame(draw)
      }
    }

    const schedule = () => {
      if (raf || reducedMotion) return
      raf = requestAnimationFrame(draw)
    }

    const handlePointerMove = (event: PointerEvent) => {
      const rect = host.getBoundingClientRect()
      pointerX = event.clientX - rect.left
      pointerY = event.clientY - rect.top
      pointerActive = true
      schedule()
    }

    const handlePointerLeave = () => {
      pointerActive = false
      schedule()
    }

    const observer = new ResizeObserver(rebuildGrid)
    observer.observe(host)

    // Re-read theme text color if light/dark theme toggles on documentElement
    const themeObserver = new MutationObserver(() => {
      readColor()
      draw(performance.now())
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] })

    host.addEventListener("pointermove", handlePointerMove, { passive: true })
    host.addEventListener("pointerleave", handlePointerLeave, { passive: true })
    rebuildGrid()

    onCleanup(() => {
      if (raf) cancelAnimationFrame(raf)
      observer.disconnect()
      themeObserver.disconnect()
      host.removeEventListener("pointermove", handlePointerMove)
      host.removeEventListener("pointerleave", handlePointerLeave)
    })
  })

  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      class="pointer-events-none absolute inset-0 size-full text-v2-text-text-base select-none"
    />
  )
}
