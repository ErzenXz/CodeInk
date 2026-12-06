// Lists the latest GitHub release for each channel on the download page (opencode.ai split button + horizontal rows).
const repo = "ErzenXz/CodeInk"
const releasesPage = `https://github.com/${repo}/releases`
const tabs = [...document.querySelectorAll("[data-channel]")]
const status = document.querySelector("#release-status")
const note = document.querySelector("#channel-note")
const panel = document.querySelector("#release-panel")
const notes = document.querySelector("#release-notes")
const checksums = document.querySelector("#release-checksums")
const list = document.querySelector("#download-rows")
const splitMain = document.querySelector("#split-primary")
const splitToggle = document.querySelector("#split-toggle")
const splitMenu = document.querySelector("#split-menu")

const hostOS = detectOS()

const osIcons = {
  mac: `<svg class="dl-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11.66 8.46c-.01-1.46 1.19-2.16 1.24-2.2-.68-.99-1.73-1.12-2.1-1.14-.89-.09-1.75.53-2.2.53-.46 0-1.16-.52-1.91-.5-.98.01-1.89.57-2.39 1.45-1.02 1.77-.26 4.39.73 5.83.48.7 1.06 1.49 1.82 1.46.73-.03 1.01-.47 1.89-.47.88 0 1.13.47 1.9.46.79-.01 1.29-.71 1.77-1.42.56-.82.79-1.61.8-1.65-.02-.01-1.54-.59-1.55-2.35ZM10.22 4.17c.4-.49.68-1.17.6-1.85-.58.02-1.29.39-1.7.87-.37.43-.7 1.12-.61 1.78.65.05 1.31-.33 1.71-.8Z"/></svg>`,
  win: `<svg class="dl-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1.5 3.3 7.2 2.5v5.1H1.5V3.3Zm6.5-.9L14.5 1.5v6.1H8V2.4ZM1.5 8.4h5.7v5.1l-5.7-.8V8.4Zm6.5 0h6.5v6.1L8 13.6V8.4Z"/></svg>`,
  linux: `<svg class="dl-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" /><path d="M5 6.5 7 8 5 9.5M8.5 9.5h2.5" /></svg>`,
}

const assets = [
  ["mac", "mac-arm64.dmg", "macOS (Apple Silicon)", ".dmg"],
  ["mac", "mac-x64.dmg", "macOS (Intel)", ".dmg"],
  ["win", "win-x64.exe", "Windows (x64)", ".exe"],
  ["linux", "linux-x64.AppImage", "Linux (AppImage, x64)", "AppImage"],
  ["linux", "linux-arm64.AppImage", "Linux (AppImage, ARM64)", "AppImage"],
  ["linux", "linux-x64.deb", "Linux (.deb, x64)", ".deb"],
  ["linux", "linux-arm64.deb", "Linux (.deb, ARM64)", ".deb"],
]

const channels = {
  production: {
    label: "Production",
    note: "Stable builds from the main branch.",
    match: (release) => !release.prerelease && !release.tag_name.includes("-early-access"),
  },
  "early-access": {
    label: "Early Access",
    note: "Newest changes from development. Installs separately as CodeInk Early Access, with its own session data.",
    match: (release) => release.prerelease && release.tag_name.includes("-early-access"),
  },
}

let request
let catalog

// Split dropdown toggle
if (splitToggle && splitMenu) {
  splitToggle.addEventListener("click", (event) => {
    event.stopPropagation()
    const expanded = splitToggle.getAttribute("aria-expanded") === "true"
    splitToggle.setAttribute("aria-expanded", String(!expanded))
    splitMenu.hidden = expanded
  })
  document.addEventListener("click", (event) => {
    if (!splitMenu.hidden && !splitMenu.contains(event.target) && !splitToggle.contains(event.target)) {
      splitToggle.setAttribute("aria-expanded", "false")
      splitMenu.hidden = true
    }
  })
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !splitMenu.hidden) {
      splitToggle.setAttribute("aria-expanded", "false")
      splitMenu.hidden = true
      splitToggle.focus()
    }
  })
}

async function load(channel) {
  history.replaceState(null, "", channel === "early-access" ? "#early-access" : location.pathname + location.search)
  request?.abort()
  const controller = new AbortController()
  request = controller
  const config = channels[channel]
  tabs.forEach((tab) => {
    const selected = tab.dataset.channel === channel
    tab.setAttribute("aria-selected", String(selected))
    tab.tabIndex = selected ? 0 : -1
    if (selected) panel.setAttribute("aria-labelledby", tab.id)
  })
  note.textContent = config.note
  notes.href = releasesPage
  notes.textContent = "All releases and checksums"
  checksums.hidden = true

  if (!catalog) {
    panel.setAttribute("aria-busy", "true")
    status.textContent = "Checking GitHub for the latest release…"
    list.replaceChildren(placeholderRow(), placeholderRow(), placeholderRow())
  }

  const timeout = setTimeout(() => controller.abort(), 15000)
  try {
    if (!catalog) {
      const response = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, {
        signal: controller.signal,
        headers: { Accept: "application/vnd.github+json" },
      })
      if (!response.ok) throw new Error(`GitHub responded with ${response.status}`)
      const releases = await response.json()
      if (!Array.isArray(releases)) throw new Error("Unexpected release list")
      catalog = releases
    }
    if (request !== controller) return
    const release = catalog
      .filter((release) => !release.draft && config.match(release))
      .sort((a, b) => {
        const left = /^v(\d+)\.(\d+)\.(\d+)/.exec(a.tag_name)?.slice(1).map(Number) ?? []
        const right = /^v(\d+)\.(\d+)\.(\d+)/.exec(b.tag_name)?.slice(1).map(Number) ?? []
        return (
          (right[0] ?? 0) - (left[0] ?? 0) ||
          (right[1] ?? 0) - (left[1] ?? 0) ||
          (right[2] ?? 0) - (left[2] ?? 0) ||
          Date.parse(b.published_at) - Date.parse(a.published_at)
        )
      })[0]

    panel.removeAttribute("aria-busy")
    if (!release) {
      status.textContent = `No ${config.label} build has been published yet. Follow progress on GitHub Releases.`
      list.replaceChildren(emptyRow("No build yet for this channel."))
      return
    }

    status.replaceChildren(
      strong(release.name || release.tag_name),
      ` · ${new Date(release.published_at).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}`,
    )
    if (release.html_url?.startsWith(`${releasesPage}/`)) notes.href = release.html_url
    notes.textContent = "Release notes"
    const sums = (release.assets ?? []).find((asset) => asset.name === "SHA256SUMS.txt")
    if (isReleaseDownload(sums?.browser_download_url)) {
      checksums.href = sums.browser_download_url
      checksums.hidden = false
    }

    const resolved = []
    assets.forEach(([platform, suffix, label, ext]) => {
      if (platform === "mac" && !hasSignedMacBuild(release.tag_name, channel)) return
      const asset = (release.assets ?? []).find((item) => normalize(item.name).endsWith(suffix.toLowerCase()))
      if (!isReleaseDownload(asset?.browser_download_url)) return
      resolved.push({
        platform,
        label,
        ext,
        url: asset.browser_download_url,
        meta: [ext, asset.size && size(asset.size)].filter(Boolean).join(" · "),
      })
    })

    // Pick primary recommended build for the split hero button
    const primary = resolved.find((item) => item.platform === hostOS) ?? resolved[0]
    if (splitMain && primary) {
      splitMain.href = primary.url
      const osLabel = { mac: "macOS", win: "Windows", linux: "Linux" }[primary.platform]
      splitMain.replaceChildren(iconNode(primary.platform), span("", `Download for ${osLabel}`))
    }

    if (splitMenu) {
      splitMenu.replaceChildren(
        ...resolved.map((item) => {
          const a = document.createElement("a")
          a.href = item.url
          a.setAttribute("role", "menuitem")
          const left = span("menu-item-left")
          left.append(iconNode(item.platform), span("", item.label))
          a.append(left, span("menu-item-meta", item.meta))
          return a
        }),
      )
    }

    if (!resolved.length) {
      list.replaceChildren(emptyRow("No downloadable builds found for this release."))
      return
    }

    let highlighted = false
    list.replaceChildren(
      ...resolved.map((item) => {
        const isPrimary = !highlighted && item.platform === hostOS
        if (isPrimary) highlighted = true
        const li = document.createElement("li")
        li.className = "dl-row"

        const info = document.createElement("div")
        info.className = "dl-info"
        info.append(iconNode(item.platform), span("dl-name", item.label))
        if (isPrimary) info.append(span("dl-host-tag", "This computer"))

        const right = document.createElement("div")
        right.className = "dl-right"
        const meta = document.createElement("span")
        meta.className = "download-meta"
        meta.textContent = item.meta
        const btn = document.createElement("a")
        btn.className = isPrimary ? "dl-btn dl-btn-primary" : "dl-btn"
        btn.href = item.url
        btn.textContent = "Download"
        btn.setAttribute("aria-label", `Download ${config.label} for ${item.label}`)
        right.append(meta, btn)

        li.append(info, right)
        return li
      }),
    )
  } catch {
    if (request !== controller) return
    panel.removeAttribute("aria-busy")
    status.textContent = "Couldn’t reach GitHub to list downloads. Download directly from GitHub Releases instead."
    const li = document.createElement("li")
    li.className = "dl-row"
    const left = document.createElement("span")
    left.className = "dl-name"
    left.textContent = "GitHub Releases"
    const right = document.createElement("div")
    right.className = "dl-right"
    const retry = document.createElement("button")
    retry.type = "button"
    retry.className = "retry"
    retry.textContent = "Try again"
    retry.addEventListener("click", () => {
      panel.focus()
      load(tabs.find((tab) => tab.getAttribute("aria-selected") === "true").dataset.channel)
    })
    const link = document.createElement("a")
    link.className = "dl-btn dl-btn-primary"
    link.href = releasesPage
    link.textContent = "Open Releases"
    right.append(retry, link)
    li.append(left, right)
    list.replaceChildren(li)
  } finally {
    clearTimeout(timeout)
  }
}

tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => {
    if (tab.getAttribute("aria-selected") !== "true") load(tab.dataset.channel)
  })
  tab.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    const target =
      event.key === "Home"
        ? tabs[0]
        : event.key === "End"
          ? tabs.at(-1)
          : tabs[(index + (event.key === "ArrowLeft" ? tabs.length - 1 : 1)) % tabs.length]
    target.focus()
    if (target.getAttribute("aria-selected") !== "true") load(target.dataset.channel)
  })
})

load(location.hash === "#early-access" ? "early-access" : "production")
window.addEventListener("hashchange", () => load(location.hash === "#early-access" ? "early-access" : "production"))

function normalize(name) {
  return name
    .toLowerCase()
    .replace(/-linux-(x86_64|amd64)\./, "-linux-x64.")
    .replace(/-linux-aarch64\./, "-linux-arm64.")
}

function isReleaseDownload(url) {
  return typeof url === "string" && url.startsWith(`${releasesPage}/download/`)
}

function hasSignedMacBuild(tag, channel) {
  const version = /^v(\d+)\.(\d+)\.(\d+)(?:-early-access)?$/.exec(tag)
  if (!version) return false
  const [major, minor, patch] = version.slice(1).map(Number)
  if (major !== 0 || minor !== 1) return true
  return patch > (channel === "early-access" ? 15 : 16)
}

function size(bytes) {
  return `${Math.max(1, Math.round(bytes / 1048576))} MB`
}

function placeholderRow() {
  const li = document.createElement("li")
  li.className = "dl-row"
  const span = document.createElement("span")
  span.className = "download-placeholder"
  span.setAttribute("aria-hidden", "true")
  li.append(span)
  return li
}

function emptyRow(text) {
  const li = document.createElement("li")
  const p = document.createElement("p")
  p.className = "download-empty"
  p.textContent = text
  li.append(p)
  return li
}

function strong(text) {
  return Object.assign(document.createElement("strong"), { textContent: text })
}

function span(className, text = "") {
  const el = document.createElement("span")
  if (className) el.className = className
  if (text) el.textContent = text
  return el
}

function iconNode(platform) {
  const tpl = document.createElement("template")
  tpl.innerHTML = osIcons[platform] ?? ""
  return tpl.content.firstElementChild.cloneNode(true)
}

function detectOS() {
  const platform = `${navigator.userAgentData?.platform ?? ""} ${navigator.platform ?? ""} ${navigator.userAgent}`
  if (/android|iphone|ipad/i.test(platform)) return
  if (/mac/i.test(platform) && navigator.maxTouchPoints > 1) return
  if (/mac/i.test(platform)) return "mac"
  if (/win/i.test(platform)) return "win"
  if (/linux|x11/i.test(platform)) return "linux"
}
