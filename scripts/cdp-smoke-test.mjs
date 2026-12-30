#!/usr/bin/env node
/**
 * Orca Phase 6B/6C live Electron CDP smoke test.
 * Connects to Electron remote debugging port (default http://127.0.0.1:9433),
 * executes real coordinate mouse clicks + layout/DOM assertions, and saves screenshots.
 */
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const CDP_BASE = process.env.ORCA_CDP_URL || 'http://127.0.0.1:9433'
const SCREENSHOT_DIR = resolve(process.cwd(), '.cdp-smoke-screenshots')

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`)
  }
}

async function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true })
    ws.addEventListener('error', rej, { once: true })
  })
  let nextId = 1
  const pending = new Map()
  const listeners = new Map()

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data))
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) {
        rej(new Error(`${msg.error.message} (${msg.error.code})`))
      } else {
        res(msg.result)
      }
      return
    }
    if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) {
        fn(msg.params)
      }
    }
  })

  return {
    send(method, params = {}) {
      const id = nextId++
      return new Promise((res, rej) => {
        pending.set(id, { res, rej })
        ws.send(JSON.stringify({ id, method, params }))
      })
    },
    on(method, fn) {
      const list = listeners.get(method) ?? []
      list.push(fn)
      listeners.set(method, list)
    },
    close() {
      ws.close()
    }
  }
}

async function evalJs(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression: `(async () => { ${expression} })()`,
    returnByValue: true,
    awaitPromise: true
  })
  if (res.exceptionDetails) {
    throw new Error(
      `JS eval error: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description ?? ''}`
    )
  }
  return res.result?.value
}

async function waitForSelector(cdp, selector, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = await evalJs(
      cdp,
      `return Boolean(document.querySelector(${JSON.stringify(selector)}))`
    )
    if (found) {
      return true
    }
    await sleep(120)
  }
  throw new Error(`Timed out waiting for selector: ${selector}`)
}

async function clickReal(cdp, selector, { verifyHit = true, scrollIntoView = false } = {}) {
  if (scrollIntoView) {
    await evalJs(
      cdp,
      `document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ inline: 'center', block: 'center' })`
    )
    await sleep(150)
  }
  const info = await evalJs(
    cdp,
    `
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    const hitOk = Boolean(hit && (el === hit || el.contains(hit) || hit.contains(el)));
    return { x, y, width: r.width, height: r.height, hitOk, hitTag: hit?.tagName, hitTestId: hit?.getAttribute?.('data-testid') };
    `
  )
  assert(info && info.width > 0 && info.height > 0, `Element not visible for click: ${selector}`)
  if (verifyHit) {
    assert(
      info.hitOk,
      `elementFromPoint(${info.x.toFixed(1)}, ${info.y.toFixed(1)}) missed ${selector}, hit ${info.hitTag} (${info.hitTestId})`
    )
  }
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: info.x,
    y: info.y
  })
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: info.x,
    y: info.y,
    button: 'left',
    clickCount: 1
  })
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: info.x,
    y: info.y,
    button: 'left',
    clickCount: 1
  })
  await sleep(220)
  return info
}

async function saveShot(cdp, filename) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const outPath = join(SCREENSHOT_DIR, filename)
  await writeFile(outPath, Buffer.from(data, 'base64'))
  return outPath
}

async function verifyInstalledModelPicker(cdp, triggerSelector, label, shotName = null) {
  await waitForSelector(cdp, triggerSelector)
  await clickReal(cdp, triggerSelector)
  await waitForSelector(cdp, '[data-testid="model-effort-popover"]')
  // Wait briefly for CLI radar to finish if still loading
  const deadline = Date.now() + 12000
  let tabState = null
  while (Date.now() < deadline) {
    tabState = await evalJs(
      cdp,
      `
      const popover = document.querySelector('[data-testid="model-effort-popover"]');
      if (!popover) return null;
      const tabs = [...popover.querySelectorAll('[data-testid^="cli-tab-"]')].map((el) =>
        el.getAttribute('data-testid')?.replace('cli-tab-', '')
      );
      return { tabs };
      `
    )
    if (
      tabState &&
      tabState.tabs.includes('agy') &&
      tabState.tabs.includes('grok') &&
      tabState.tabs.includes('cursor')
    ) {
      break
    }
    await sleep(300)
  }
  assert(
    tabState &&
      tabState.tabs.includes('agy') &&
      tabState.tabs.includes('grok') &&
      tabState.tabs.includes('cursor'),
    `${label}: expected agy, grok, cursor tabs, got ${JSON.stringify(tabState)}`
  )
  assert(
    !tabState.tabs.includes('codex') && !tabState.tabs.includes('kiro'),
    `${label}: uninstalled codex/kiro must be hidden, got ${JSON.stringify(tabState.tabs)}`
  )

  await clickReal(cdp, '[data-testid="cli-tab-grok"]')
  const grokModels = await evalJs(
    cdp,
    `return document.querySelectorAll('[data-testid="model-effort-popover"] [data-testid^="model-option-grok-"]').length`
  )
  assert(grokModels >= 1, `${label}: expected >= 1 grok model, got ${grokModels}`)

  await clickReal(cdp, '[data-testid="cli-tab-cursor"]')
  const cursorInfo = await evalJs(
    cdp,
    `
    return {
      models: document.querySelectorAll('[data-testid="model-effort-popover"] [data-testid^="model-option-cursor-"]').length,
      hasFilter: Boolean(document.querySelector('[data-testid="model-effort-popover"] [data-testid="model-filter-input"]'))
    };
    `
  )
  assert(
    cursorInfo.models >= 1,
    `${label}: expected >= 1 cursor model, got ${JSON.stringify(cursorInfo)}`
  )

  let shotPath = null
  if (shotName) {
    shotPath = await saveShot(cdp, shotName)
  }
  await clickReal(cdp, triggerSelector)
  await sleep(150)
  return { tabs: tabState.tabs, grokModels, cursorModels: cursorInfo.models, shotPath }
}

function restoreElectronWindowOnWindows() {
  if (process.platform !== 'win32') {
    return
  }
  try {
    const ps = `
      Add-Type -TypeDefinition @"
      using System;
      using System.Runtime.InteropServices;
      public class WinApi {
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
      }
"@
      Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object {
        [WinApi]::ShowWindow($_.MainWindowHandle, 9) | Out-Null
        [WinApi]::SetForegroundWindow($_.MainWindowHandle) | Out-Null
      }
    `
    execFileSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore' })
  } catch {
    // Non-fatal
  }
}

async function main() {
  await mkdir(SCREENSHOT_DIR, { recursive: true })
  const targetsRes = await fetch(`${CDP_BASE}/json/list`)
  assert(targetsRes.ok, `Cannot reach Electron CDP at ${CDP_BASE}. Start pnpm dev first.`)
  const targets = await targetsRes.json()
  const page = targets.find(
    (t) => t.type === 'page' && t.webSocketDebuggerUrl && !String(t.url).startsWith('devtools://')
  )
  assert(page, `No Electron renderer page found at ${CDP_BASE}`)

  const cdp = await createCdpClient(page.webSocketDebuggerUrl)
  const consoleErrors = []
  const ignoredExternalErrors = []
  const pageErrors = []
  const shots = []

  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') {
      const text = (p.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ')
      if (/hostedReview:forBranch|Gitea request failed/i.test(text)) {
        ignoredExternalErrors.push(text)
      } else {
        consoleErrors.push(text)
      }
    }
  })
  cdp.on('Runtime.exceptionThrown', (p) => {
    pageErrors.push(
      p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? 'Unknown'
    )
  })

  try {
    await cdp.send('Runtime.enable')
    await cdp.send('Page.enable')
    await cdp.send('Page.bringToFront')

    const vis = await evalJs(cdp, 'return document.visibilityState')
    if (vis === 'hidden') {
      restoreElectronWindowOnWindows()
      await sleep(400)
    }

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false
    })
    await sleep(300)

    // If currently on Settings page, return to main workspace first
    await evalJs(
      cdp,
      `
      if (!document.querySelector('[data-testid="orchestrator-back-btn"], [data-testid="orchestrator-console-toggle"]')) {
        const backBtn = [...document.querySelectorAll('button')].find((b) =>
          /返回应用|Back to app/i.test(b.textContent || '')
        );
        backBtn?.click();
      }
      `
    )
    await waitForSelector(
      cdp,
      '[data-testid="orchestrator-back-btn"], [data-testid="orchestrator-console-toggle"]',
      15000
    )

    // Ensure orchestrator is open and on "编排" tab
    const inOrch = await evalJs(
      cdp,
      'return Boolean(document.querySelector(\'[data-testid="orchestrator-back-btn"]\'))'
    )
    if (!inOrch) {
      await clickReal(cdp, '[data-testid="orchestrator-console-toggle"]')
      await waitForSelector(cdp, '[data-testid="orchestrator-back-btn"]')
    }
    const onBlueprintTab = await evalJs(
      cdp,
      'return Boolean(document.querySelector(\'[data-testid="blueprint-sidebar"]\'))'
    )
    if (!onBlueprintTab) {
      await clickReal(cdp, '[data-testid="mode-switch-dag-workflow"]')
      await waitForSelector(cdp, '[data-testid="blueprint-sidebar"]')
    }

    // 1. Topbar no-drag audit + leaked background drag check + round-trip switching
    const topbarAudit = await evalJs(
      cdp,
      `
      const header = document.querySelector('[data-testid="orchestrator-back-btn"]')?.closest('header');
      if (!header) return null;
      const controls = [...header.querySelectorAll('button, [role="tab"]')].map((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          testId: el.getAttribute('data-testid'),
          appRegion: getComputedStyle(el).webkitAppRegion,
          hitOk: Boolean(hit && (el === hit || el.contains(hit) || hit.contains(el)))
        };
      });
      const leakedDrag = [...document.querySelectorAll('*')].filter((el) => {
        if (header.contains(el)) return false;
        const st = getComputedStyle(el);
        if (st.webkitAppRegion !== 'drag' || st.visibility === 'hidden' || st.display === 'none') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top < 48;
      }).map((el) => el.className);
      return { headerAppRegion: getComputedStyle(header).webkitAppRegion, controls, leakedDrag };
      `
    )
    assert(topbarAudit, 'Could not find orchestrator topbar <header>')
    assert(
      topbarAudit.headerAppRegion === 'no-drag',
      `Header appRegion expected no-drag, got ${topbarAudit.headerAppRegion}`
    )
    assert(
      topbarAudit.leakedDrag.length === 0,
      `Leaked background drag regions: ${JSON.stringify(topbarAudit.leakedDrag)}`
    )
    for (const ctrl of topbarAudit.controls) {
      assert(
        ctrl.appRegion === 'no-drag',
        `Topbar button ${ctrl.testId} webkitAppRegion=${ctrl.appRegion}`
      )
      assert(ctrl.hitOk, `Topbar button ${ctrl.testId} failed elementFromPoint`)
    }

    // Switch orchestrate -> solo (verify solo model picker) -> orchestrate -> history open/close -> classic -> orchestrate
    await clickReal(cdp, '[data-testid="mode-switch-single-chat"]')
    await waitForSelector(cdp, '[data-testid="split-view-toggle"]')
    const soloPickerCheck = await verifyInstalledModelPicker(
      cdp,
      '[data-testid^="solo-header-model-trigger-"]',
      'SoloChatWorkspace',
      '06-solo-chat-model-picker-grok-cursor.png'
    )
    if (soloPickerCheck.shotPath) {
      shots.push(soloPickerCheck.shotPath)
    }
    await clickReal(cdp, '[data-testid="mode-switch-dag-workflow"]')
    await waitForSelector(cdp, '[data-testid="blueprint-sidebar"]')
    await clickReal(cdp, '[data-testid="blueprint-history-toggle"]')
    await waitForSelector(cdp, '[data-testid="blueprint-history-drawer"]')
    await clickReal(cdp, '[data-testid="blueprint-history-toggle"]')
    await sleep(150)
    await clickReal(cdp, '[data-testid="orchestrator-back-btn"]')
    await waitForSelector(cdp, '[data-testid="orchestrator-console-toggle"]')
    await clickReal(cdp, '[data-testid="orchestrator-console-toggle"]')
    await waitForSelector(cdp, '[data-testid="blueprint-sidebar"]')
    shots.push(await saveShot(cdp, '01-orchestrator-topbar-and-builtins.png'))

    // 2. Builtin group blueprints restored & protected (no delete button in menu)
    const builtinCheck = await evalJs(
      cdp,
      `
      const items = [...document.querySelectorAll('[data-testid^="blueprint-item-blueprint_"]')];
      const names = items.map((el) => el.textContent?.trim() || '');
      const devGroup = document.querySelector('[data-testid="blueprint-group-group_development"]');
      const devItems = devGroup ? [...devGroup.querySelectorAll('[data-testid^="blueprint-item-"]')] : [];
      const firstBuiltinId = devItems[0]?.getAttribute('data-testid')?.replace('blueprint-item-', '') ?? null;
      return { totalCount: items.length, devCount: devItems.length, firstBuiltinId, names };
      `
    )
    assert(
      builtinCheck.devCount >= 1,
      `Expected builtin dev group to have >= 1 blueprint, got ${JSON.stringify(builtinCheck)}`
    )
    const builtinMenuBtn = `[data-testid="blueprint-item-menu-btn-${builtinCheck.firstBuiltinId}"]`
    await evalJs(cdp, `document.querySelector(${JSON.stringify(builtinMenuBtn)})?.click()`)
    await waitForSelector(cdp, `[data-testid="blueprint-item-menu-${builtinCheck.firstBuiltinId}"]`)
    const builtinHasDelete = await evalJs(
      cdp,
      `return Boolean(document.querySelector('[data-testid="blueprint-menu-delete-${builtinCheck.firstBuiltinId}"]'))`
    )
    assert(
      !builtinHasDelete,
      `Builtin blueprint ${builtinCheck.firstBuiltinId} must not show delete menu item`
    )
    // Close menu by clicking title
    await clickReal(cdp, '[data-testid="blueprint-title-display"]')
    await evalJs(cdp, 'document.activeElement?.blur?.()')
    await sleep(120)

    // 3. New draft unique naming + AI draft model picker
    await clickReal(cdp, '[data-testid="blueprint-add-mode-btn"]')
    await waitForSelector(cdp, '[data-testid="blueprint-empty-canvas"]')
    const draftCheck = await evalJs(
      cdp,
      `
      const draftTitle = document.querySelector('[data-testid="blueprint-title-display"]')?.textContent?.trim() || '';
      const existingNames = [...document.querySelectorAll('[data-testid^="blueprint-item-"]:not([data-testid="blueprint-item-draft_new"])')]
        .map((el) => el.textContent?.trim() || '');
      return { draftTitle, collides: existingNames.includes(draftTitle) };
      `
    )
    assert(
      draftCheck.draftTitle && !draftCheck.collides,
      `Draft name collided: ${JSON.stringify(draftCheck)}`
    )
    const draftPickerCheck = await verifyInstalledModelPicker(
      cdp,
      '[data-testid="blueprint-empty-model-picker"]',
      'BlueprintEmptyCanvas',
      '02-empty-draft-ai-model-picker.png'
    )
    if (draftPickerCheck.shotPath) {
      shots.push(draftPickerCheck.shotPath)
    }

    // 4. Node delete feedback on 1 node + smooth delete on >1 nodes (on temp custom blueprint)
    await clickReal(cdp, '[data-testid="blueprint-empty-add-stage-btn"]')
    await waitForSelector(cdp, '[data-testid="blueprint-node-drawer"]')
    await waitForSelector(cdp, '[data-testid="node-config-delete-btn"]')
    const tempBpId = await evalJs(
      cdp,
      `
      const active = [...document.querySelectorAll('[data-testid^="blueprint-item-"]')]
        .find((el) => el.parentElement?.className?.includes('border-[#10B981]'));
      return active?.getAttribute('data-testid')?.replace('blueprint-item-', '') ?? null;
      `
    )
    await clickReal(cdp, '[data-testid="node-config-delete-btn"]', { scrollIntoView: true })
    await sleep(250)
    const singleNodeNotice = await evalJs(cdp, 'return document.body.innerText')
    assert(
      singleNodeNotice.includes('至少保留 1 个节点'),
      'Expected plain-Chinese single-node delete warning notice'
    )
    shots.push(await saveShot(cdp, '04-node-delete-and-single-node-warning.png'))

    await clickReal(cdp, '[data-testid^="blueprint-stage-add-node-"]')
    await sleep(350)
    const countAfterAdd = await evalJs(
      cdp,
      'return document.querySelectorAll(\'[data-testid^="blueprint-node-card-"]\').length'
    )
    assert(countAfterAdd === 2, `Expected 2 nodes after add, got ${countAfterAdd}`)
    await clickReal(cdp, '[data-testid="node-config-delete-btn"]', { scrollIntoView: true })
    await sleep(350)
    const countAfterDel = await evalJs(
      cdp,
      'return document.querySelectorAll(\'[data-testid^="blueprint-node-card-"]\').length'
    )
    assert(countAfterDel === 1, `Expected 1 node after delete, got ${countAfterDel}`)

    // Clean up temporary custom blueprint
    if (tempBpId && tempBpId !== 'draft_new') {
      await evalJs(
        cdp,
        `
        const row = document.querySelector('[data-testid="blueprint-item-${tempBpId}"]');
        row?.scrollIntoView({ block: 'center' });
        document.querySelector('[data-testid="blueprint-item-menu-btn-${tempBpId}"]')?.click();
        `
      )
      await waitForSelector(cdp, `[data-testid="blueprint-menu-delete-${tempBpId}"]`)
      await evalJs(
        cdp,
        `document.querySelector('[data-testid="blueprint-menu-delete-${tempBpId}"]')?.click()`
      )
      await waitForSelector(cdp, `[data-testid="blueprint-delete-confirm-${tempBpId}"]`)
      await clickReal(cdp, `[data-testid="blueprint-delete-confirm-${tempBpId}"]`)
      await sleep(300)
    }

    // 5. Select builtin multi-stage blueprint -> test AI adjust model picker -> test rightmost card drawer visibility at 1280x800
    await clickReal(cdp, `[data-testid="blueprint-item-${builtinCheck.firstBuiltinId}"]`)
    await waitForSelector(cdp, '[data-testid="blueprint-ai-adjust-btn"]')
    await clickReal(cdp, '[data-testid="blueprint-ai-adjust-btn"]')
    await waitForSelector(cdp, '[data-testid="blueprint-adjust-model-picker"]')
    await clickReal(cdp, '[data-testid="blueprint-adjust-model-picker"]')
    await waitForSelector(cdp, '[data-testid="model-effort-popover"]')
    shots.push(await saveShot(cdp, '03-ai-adjust-model-picker.png'))
    await clickReal(cdp, '[data-testid="blueprint-ai-adjust-btn"]')
    await sleep(200)

    // 5b. Open first AI node in builtin blueprint and verify node-config-model-select shows agy/grok/cursor and hides codex/kiro
    const firstAiCardSelector = await evalJs(
      cdp,
      `
      const cards = [...document.querySelectorAll('[data-testid^="blueprint-node-card-"]')];
      const aiCard = cards.find((c) => !/人工门禁|本地脚本/.test(c.textContent || ''));
      const id = aiCard?.getAttribute('data-testid');
      return id ? '[data-testid="' + id + '"]' : null;
      `
    )
    assert(firstAiCardSelector, 'No AI node card found on builtin blueprint')
    await clickReal(cdp, firstAiCardSelector, { scrollIntoView: true })
    await waitForSelector(cdp, '[data-testid="node-config-model-select"]')
    const nodeSelectCheck = await evalJs(
      cdp,
      `
      const sel = document.querySelector('[data-testid="node-config-model-select"]');
      const values = [...sel.options].map((o) => o.value);
      return {
        totalOptions: values.length,
        hasAgy: values.some((v) => v.startsWith('agy::')),
        hasGrok: values.some((v) => v.startsWith('grok::')),
        hasCursor: values.some((v) => v.startsWith('cursor::')),
        hasCodex: values.some((v) => v.startsWith('codex::')),
        hasKiro: values.some((v) => v.startsWith('kiro::'))
      };
      `
    )
    assert(
      nodeSelectCheck.hasAgy && nodeSelectCheck.hasGrok && nodeSelectCheck.hasCursor,
      `BlueprintNodeConfigForm missing installed CLIs: ${JSON.stringify(nodeSelectCheck)}`
    )
    assert(
      !nodeSelectCheck.hasCodex && !nodeSelectCheck.hasKiro,
      `BlueprintNodeConfigForm leaked uninstalled codex/kiro: ${JSON.stringify(nodeSelectCheck)}`
    )
    shots.push(await saveShot(cdp, '07-node-config-model-select-grok-cursor.png'))

    const rightmostCardSelector = await evalJs(
      cdp,
      `
      const cards = [...document.querySelectorAll('[data-testid^="blueprint-node-card-"]')];
      cards.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
      const id = cards[0]?.getAttribute('data-testid');
      return id ? '[data-testid="' + id + '"]' : null;
      `
    )
    assert(rightmostCardSelector, 'No node cards found on builtin blueprint')
    await clickReal(cdp, rightmostCardSelector, { scrollIntoView: true })
    await waitForSelector(cdp, '[data-testid="blueprint-node-drawer"]')
    await sleep(550)

    const clipCheck = await evalJs(
      cdp,
      `
      const canvas = document.querySelector('[data-testid="blueprint-state-machine-canvas"]').getBoundingClientRect();
      const drawer = document.querySelector('[data-testid="blueprint-node-drawer"]').getBoundingClientRect();
      const card = document.querySelector(${JSON.stringify(rightmostCardSelector)}).getBoundingClientRect();
      return {
        canvas: { left: Math.round(canvas.left), right: Math.round(canvas.right) },
        drawer: { left: Math.round(drawer.left), right: Math.round(drawer.right) },
        card: { left: Math.round(card.left), right: Math.round(card.right) },
        insideCanvas: card.left >= canvas.left - 1 && card.right <= canvas.right + 1,
        clearOfDrawer: card.right <= drawer.left + 1
      };
      `
    )
    assert(
      clipCheck.insideCanvas && clipCheck.clearOfDrawer,
      `Rightmost card clipped by drawer at 1280x800: ${JSON.stringify(clipCheck)}`
    )
    shots.push(await saveShot(cdp, '05-node-drawer-1280x800-no-clip.png'))

    assert(consoleErrors.length === 0, `Console errors detected: ${JSON.stringify(consoleErrors)}`)
    assert(pageErrors.length === 0, `Page errors detected: ${JSON.stringify(pageErrors)}`)

    console.log(
      JSON.stringify(
        {
          ok: true,
          topbarControls: topbarAudit.controls.length,
          leakedDragCount: topbarAudit.leakedDrag.length,
          builtinDevCount: builtinCheck.devCount,
          draftTitle: draftCheck.draftTitle,
          soloPickerCheck: {
            tabs: soloPickerCheck.tabs,
            grokModels: soloPickerCheck.grokModels,
            cursorModels: soloPickerCheck.cursorModels
          },
          draftPickerCheck: {
            tabs: draftPickerCheck.tabs,
            grokModels: draftPickerCheck.grokModels,
            cursorModels: draftPickerCheck.cursorModels
          },
          nodeSelectCheck,
          clipCheck,
          consoleErrors: consoleErrors.length,
          ignoredExternalErrors: ignoredExternalErrors.length,
          pageErrors: pageErrors.length,
          screenshots: shots
        },
        null,
        2
      )
    )
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {})
    cdp.close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
