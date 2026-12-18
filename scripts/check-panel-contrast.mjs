#!/usr/bin/env node
/**
 * Local (non-CI) contrast + typography check for the settings panel against
 * the real host stylesheets. Self-contained: the mount stub lives in
 * scripts/panel-contrast-harness/, and the host CSS/React assets are read
 * from this repo's node_modules (run `node scripts/link-dsh-closure.mjs`
 * first). Loads the built `lib/client.js`; checks light + dark computed
 * colours (>= 4.5:1), winning colour rules, and font metrics. Exits non-zero
 * on any failure.
 *
 * Usage: npm run check:panel
 * Env:   NODE_PATH (playwright, if not directly resolvable),
 *        PLAYWRIGHT_CHROMIUM_EXECUTABLE (optional)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..')
const built = path.join(repo, 'lib', 'client.js')
const harnessSrc = path.join(here, 'panel-contrast-harness')
const themeStyles = path.join(repo, 'node_modules', '@deepseek-ai', 'dsh-client-ui-theme', 'src', 'styles')
const reactLib = path.join(repo, 'node_modules', '@deepseek-ai', 'dsh-client-ui-react', 'lib')
const hostCss = ['design-platform.css', 'base.css']
const reactChunks = ['client.rolldown-runtime.js', 'client.react.js', 'client.react-dom.js', 'client.react-dom-client.js']

function loadPlaywright() {
  const req = createRequire(import.meta.url)
  try { return req('playwright') } catch { /* try known locations */ }
  const roots = []
  if (process.env.NODE_PATH) roots.push(...process.env.NODE_PATH.split(path.delimiter))
  const npx = path.join(os.homedir(), '.npm', '_npx')
  if (fs.existsSync(npx)) {
    for (const entry of fs.readdirSync(npx)) roots.push(path.join(npx, entry, 'node_modules'))
  }
  for (const root of roots) {
    try { return createRequire(path.join(root, 'noop.js'))('playwright') } catch { /* next */ }
  }
  console.error('FAIL: playwright not found. Install it locally or set NODE_PATH to a node_modules directory that contains it.')
  process.exit(1)
}

function findChromium() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  const cache = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
  if (!fs.existsSync(cache)) return undefined
  for (const entry of fs.readdirSync(cache)) {
    if (!entry.startsWith('chromium_headless_shell-')) continue
    const dir = path.join(cache, entry)
    for (const plat of fs.readdirSync(dir)) {
      const candidate = path.join(dir, plat, 'chrome-headless-shell')
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return undefined
}

if (!fs.existsSync(built)) {
  console.error('lib/client.js missing — run `npm run build` first')
  process.exit(1)
}
for (const file of ['harness.html', 'loader.js', 'harness.js']) {
  if (!fs.existsSync(path.join(harnessSrc, file))) {
    console.error(`FAIL: harness stub missing: ${path.join(harnessSrc, file)}`)
    process.exit(1)
  }
}
const missingAssets = [
  ...hostCss.map((file) => path.join(themeStyles, file)),
  ...reactChunks.map((file) => path.join(reactLib, file)),
].filter((file) => !fs.existsSync(file))
if (missingAssets.length > 0) {
  console.error('FAIL: host assets not found (run `node scripts/link-dsh-closure.mjs` first):')
  for (const file of missingAssets) console.error(`  missing ${file}`)
  process.exit(1)
}
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-contrast-'))
fs.mkdirSync(path.join(temp, 'assets'), { recursive: true })
for (const file of ['harness.html', 'loader.js', 'harness.js']) {
  fs.copyFileSync(path.join(harnessSrc, file), path.join(temp, file))
}
for (const file of hostCss) fs.copyFileSync(path.join(themeStyles, file), path.join(temp, 'assets', file))
for (const file of reactChunks) fs.copyFileSync(path.join(reactLib, file), path.join(temp, 'assets', file))
fs.copyFileSync(built, path.join(temp, 'assets', 'plugin-client.js'))

const FONT_EXPECT = {
  'tab-unselected': { fontSize: '13px', fontWeight: '500' },
  'tab-selected': { fontSize: '13px', fontWeight: '600' },
  input: { fontSize: '13px' },
  textarea: { fontSize: '13px' },
}

const TARGETS = [
  { name: 'btn-primary', selector: '.fsr-btn-primary', tag: 'button', className: 'fsr-btn fsr-btn-primary', text: '保存' },
  { name: 'btn', selector: '.fsr-btn:not(.fsr-btn-primary):not(.fsr-btn-quiet)', tag: 'button', className: 'fsr-btn', text: '刷新' },
  { name: 'btn-quiet', selector: '.fsr-btn-quiet', tag: 'button', className: 'fsr-btn fsr-btn-quiet', text: '清除' },
  { name: 'tab-unselected', selector: '.fsr-tab:not(.is-active):not([aria-selected="true"])', tag: 'button', className: 'fsr-tab', text: '状态' },
  { name: 'tab-selected', selector: '.fsr-tab.is-active', tag: 'button', className: 'fsr-tab is-active', text: '状态' },
  { name: 'switch-on', selector: '.fsr-switch.is-on', tag: 'button', className: 'fsr-switch fsr-switch-on is-on', text: '开' },
  { name: 'switch-off', selector: '.fsr-switch:not(.is-on)', tag: 'button', className: 'fsr-switch', text: '关' },
  { name: 'badge-neutral', selector: '.fsr-badge-neutral', tag: 'span', className: 'fsr-badge fsr-badge-neutral', text: '已配置' },
  { name: 'badge-ok', selector: '.fsr-badge-ok', tag: 'span', className: 'fsr-badge fsr-badge-ok', text: '已配置' },
  { name: 'badge-warn', selector: '.fsr-badge-warn', tag: 'span', className: 'fsr-badge fsr-badge-warn', text: '会重连机器人' },
  { name: 'badge-danger', selector: '.fsr-badge-danger', tag: 'span', className: 'fsr-badge fsr-badge-danger', text: '错误' },
  { name: 'input', selector: '.fsr-input', tag: 'input', className: 'fsr-input', text: '' },
  { name: 'textarea', selector: '.fsr-textarea', tag: 'textarea', className: 'fsr-textarea', text: 'ou_1' },
]

const { chromium } = loadPlaywright()
const executablePath = findChromium()
let browser
try {
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
} catch (error) {
  console.error(`FAIL: could not launch chromium via playwright: ${error.message}`)
  process.exit(1)
}
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
const logs = []
page.on('console', (msg) => {
  if (msg.type() !== 'error') return
  const text = msg.text()
  if (text.includes('Unsafe attempt to load URL file:')) return
  logs.push(`console.error: ${text}`)
})
page.on('pageerror', (err) => logs.push(`pageerror: ${err.message}`))
await page.goto(pathToFileURL(path.join(temp, 'harness.html')).href)
await page.waitForFunction(() => window.__bootInfo || window.__bootError, { timeout: 15000 })
const boot = await page.evaluate(() => ({ error: window.__bootError || null }))
if (boot.error) {
  console.error('harness boot failed:', boot.error)
  await browser.close()
  process.exit(1)
}

const cdp = await page.context().newCDPSession(page)
await cdp.send('DOM.enable')
await cdp.send('CSS.enable')

let failures = 0
for (const theme of ['light', 'dark']) {
  await page.evaluate((mode) => window.__harness.mount('main', mode), theme)
  await page.waitForSelector('.fsr-page', { timeout: 10000 })
  await page.waitForTimeout(400)
  await page.evaluate((targets) => {
    const root = document.querySelector('.fsr-page')
    for (const tab of root.querySelectorAll('.fsr-tab')) tab.click()
    for (const target of targets) {
      if (document.querySelector(target.selector)) continue
      const el = document.createElement(target.tag)
      el.className = target.className
      el.textContent = target.text
      el.setAttribute('data-contrast-probe', target.name)
      root.appendChild(el)
    }
  }, TARGETS)
  await page.waitForTimeout(200)
  console.log(`\n=== ${theme} ===`)
  for (const target of TARGETS) {
    const result = await page.evaluate((selector) => {
      const el = document.querySelector(selector)
      if (!el) return null
      const parse = (value) => {
        const s = String(value || '').trim()
        if (s === 'transparent' || s === '') return { r: 0, g: 0, b: 0, a: 0 }
        if (s.startsWith('color(')) {
          const nums = (s.match(/[\d.]+/g) || []).map(Number)
          return { r: nums[0] * 255, g: nums[1] * 255, b: nums[2] * 255, a: nums.length > 3 ? nums[3] : 1 }
        }
        const nums = (s.match(/[\d.]+/g) || []).map(Number)
        return { r: nums[0] ?? 0, g: nums[1] ?? 0, b: nums[2] ?? 0, a: nums.length > 3 ? nums[3] : 1 }
      }
      const over = (top, bottom) => ({
        r: top.r * top.a + bottom.r * (1 - top.a),
        g: top.g * top.a + bottom.g * (1 - top.a),
        b: top.b * top.a + bottom.b * (1 - top.a),
        a: 1,
      })
      const chain = []
      for (let node = el; node !== null; node = node.parentElement) chain.unshift(node)
      let bg = { r: 255, g: 255, b: 255, a: 1 }
      for (const node of chain) bg = over(parse(getComputedStyle(node).backgroundColor), bg)
      const fg = over(parse(getComputedStyle(el).color), bg)
      const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
      const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
      const l1 = lum(fg); const l2 = lum(bg)
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
      const cs = getComputedStyle(el)
      return {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        fg: `rgb(${fg.r.toFixed(0)},${fg.g.toFixed(0)},${fg.b.toFixed(0)})`,
        bg: `rgb(${bg.r.toFixed(0)},${bg.g.toFixed(0)},${bg.b.toFixed(0)})`,
        ratio: +ratio.toFixed(2),
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        fontFamily: cs.fontFamily,
      }
    }, target.selector)
    if (result === null) {
      console.error(`FAIL ${theme} ${target.name}: selector ${target.selector} not found`)
      failures += 1
      continue
    }
    const { root: docRoot } = await cdp.send('DOM.getDocument', { depth: 1 })
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: docRoot.nodeId, selector: target.selector })
    let winner = '(none)'
    let winnerValue = ''
    if (nodeId) {
      try {
        const matched = await cdp.send('CSS.getMatchedStylesForNode', { nodeId })
        const withColor = []
        for (const entry of matched.matchedCSSRules ?? []) {
          const prop = (entry.rule.style.cssProperties ?? []).find((item) => item.name === 'color' && !item.disabled)
          if (prop !== undefined) withColor.push({ selector: entry.rule.selectorList.text, value: prop.value ?? prop.text ?? '' })
        }
        if (withColor.length > 0) {
          const last = withColor[withColor.length - 1]
          winner = last.selector
          winnerValue = last.value
        }
      } catch { /* best-effort winner */ }
    }
    const problems = []
    if (result.ratio < 4.5) problems.push(`contrast ${result.ratio.toFixed(2)} < 4.5`)
    if (winner === '(none)' || /\.fsr-page\b[^{}]*\b(?:button|input|select|textarea)\b/.test(winner)) {
      problems.push(`winning colour rule is an element reset: ${winner}`)
    } else if (/^inherit$/i.test(String(winnerValue).trim())) {
      problems.push(`winning colour rule inherits: ${winner}`)
    }
    const fontExpect = FONT_EXPECT[target.name]
    if (fontExpect !== undefined) {
      if (fontExpect.fontSize !== undefined && result.fontSize !== fontExpect.fontSize) {
        problems.push(`font-size ${result.fontSize} != ${fontExpect.fontSize}`)
      }
      if (fontExpect.fontWeight !== undefined && result.fontWeight !== fontExpect.fontWeight) {
        problems.push(`font-weight ${result.fontWeight} != ${fontExpect.fontWeight}`)
      }
    }
    const ok = problems.length === 0
    if (!ok) failures += 1
    console.log(
      `${ok ? 'PASS' : 'FAIL'} ${target.name.padEnd(15)} ratio=${result.ratio.toFixed(2)} ` +
      `color=${result.fg} bg=${result.bg} font=${result.fontSize}/${result.fontWeight} winner=${winner}` +
      (ok ? '' : ` [${problems.join('; ')}]`),
    )
  }
}

if (logs.length > 0) {
  console.error('\nconsole/page errors:\n' + logs.join('\n'))
  failures += logs.length
}
await browser.close()
if (failures > 0) {
  console.error(`\n${failures} contrast check failure(s)`)
  process.exit(1)
}
console.log('\nAll panel contrast checks passed (light + dark).')
