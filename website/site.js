// Shared behavior for every page: color-scheme override, floating header, mobile menu, OS-aware download labels, and reveal fallback.

const storageKey = "codeink-site-theme"
const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]')
const themeButtons = [...document.querySelectorAll("[data-theme-choice]")]
const themeColors = [...document.querySelectorAll('meta[name="theme-color"]')].map((meta) => [meta, meta.content])

const applyTheme = (choice) => {
  if (colorSchemeMeta) {
    colorSchemeMeta.content = choice === "light" || choice === "dark" ? choice : "light dark"
  }
  themeColors.forEach(([meta, color]) => {
    meta.content = choice === "light" ? "#fbfbfb" : choice === "dark" ? "#0c0c0c" : color
  })
  themeButtons.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.themeChoice === choice)))
}

applyTheme(readTheme())
window.addEventListener("storage", (event) => {
  if (event.key === storageKey || event.key === null) applyTheme(readTheme())
})

themeButtons.forEach((button) =>
  button.addEventListener("click", () => {
    const choice = button.dataset.themeChoice
    try {
      if (choice === "system") localStorage.removeItem(storageKey)
      if (choice !== "system") localStorage.setItem(storageKey, choice)
    } catch {}
    applyTheme(choice)
  }),
)

const header = document.querySelector(".site-header")
const onScroll = () => header?.classList.toggle("is-scrolled", window.scrollY > 12)
onScroll()
window.addEventListener("scroll", onScroll, { passive: true })

// Close the mobile menu after picking a link, Escape, or outside click.
const menu = document.querySelector(".menu")
menu?.querySelectorAll("a").forEach((link) => link.addEventListener("click", () => menu.removeAttribute("open")))
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !menu?.open) return
  menu.removeAttribute("open")
  menu.querySelector("summary").focus()
})
document.addEventListener("click", (event) => {
  if (menu?.open && !menu.contains(event.target)) menu.removeAttribute("open")
})

const os = detectOS()
if (os) {
  const name = { mac: "macOS", win: "Windows", linux: "Linux" }[os]
  document.querySelectorAll("[data-download-label]").forEach((node) => {
    const textNode = node.querySelector("[data-label-text]")
    if (textNode) {
      textNode.textContent = `Download for ${name}`
      return
    }
    node.textContent = `Download for ${name}`
  })
  document.querySelector(`.platform[data-os="${os}"]`)?.classList.add("is-current")
}

// Fallback reveal observer only when CSS scroll-driven view() animations are unsupported.
const supportsScrollReveal =
  typeof CSS !== "undefined" && CSS.supports("(animation-timeline: view()) and (animation-range: entry)")

if (!supportsScrollReveal) {
  const reveals = document.querySelectorAll(".reveal")
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) =>
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return
          entry.target.classList.add("is-visible")
          observer.unobserve(entry.target)
        }),
      { rootMargin: "0px 0px -8% 0px" },
    )
    reveals.forEach((node) => observer.observe(node))
  }
  if (!("IntersectionObserver" in window)) reveals.forEach((node) => node.classList.add("is-visible"))
}

function readTheme() {
  try {
    const theme = localStorage.getItem(storageKey)
    return theme === "light" || theme === "dark" ? theme : "system"
  } catch {
    return "system"
  }
}

function detectOS() {
  const platform = `${navigator.userAgentData?.platform ?? ""} ${navigator.platform ?? ""} ${navigator.userAgent}`
  if (/android|iphone|ipad/i.test(platform)) return
  if (/mac/i.test(platform) && navigator.maxTouchPoints > 1) return
  if (/mac/i.test(platform)) return "mac"
  if (/win/i.test(platform)) return "win"
  if (/linux|x11/i.test(platform)) return "linux"
}

// Agent filter & click-to-copy CLI commands on agents.html
const filterInput = document.querySelector("[data-agent-filter]")
const filterCount = document.querySelector("[data-agent-count]")
if (filterInput) {
  const items = [...document.querySelectorAll("[data-agent-item]")]
  const updateFilter = () => {
    const query = filterInput.value.trim().toLowerCase()
    let visible = 0
    items.forEach((item) => {
      const match = !query || item.textContent.toLowerCase().includes(query)
      item.hidden = !match
      if (match) visible += 1
    })
    if (filterCount) filterCount.textContent = `${visible} of ${items.length}`
  }
  filterInput.addEventListener("input", updateFilter)
}

document.querySelectorAll("[data-copy]").forEach((button) => {
  button.addEventListener("click", async () => {
    const cmd = button.dataset.copy
    if (!cmd) return
    try {
      await navigator.clipboard.writeText(cmd)
      const original = button.textContent
      button.dataset.copied = "true"
      button.textContent = "Copied"
      setTimeout(() => {
        delete button.dataset.copied
        button.textContent = original
      }, 1400)
    } catch {}
  })
})
