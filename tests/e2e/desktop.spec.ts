import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { enterWorkspace } from './workspace'

test('opens the personal secretary workspace and model configuration', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-secretary-e2e-'))
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...inheritedEnv,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      BARN_USER_DATA_DIR: userData,
      BARN_UI_LANGUAGE: 'en',
    },
  })

  try {
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await enterWorkspace(window)
    await window.locator('.app-shell').evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished))
    })

    await expect(window.locator('.routines-header')).toBeVisible()
    await expect(window.getByRole('heading', { name: 'Tasks' })).toBeVisible()
    await expect(window.locator('.secretary-presence')).toBeVisible()
    await expect(window.locator('.secretary-presence [data-barn-mark]')).toBeVisible()
    expect(await window.locator('.secretary-presence [data-barn-mark]').evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(32)
    await expect(window.locator('.secretary-presence')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(window.locator('.account-avatar')).toHaveText('E')
    const accountAvatarGeometry = await window.locator('.account-row').evaluate((row) => {
      const avatar = row.querySelector<HTMLElement>('.account-avatar')
      if (avatar === null) throw new Error('Account avatar is missing')
      const rowRect = row.getBoundingClientRect()
      const avatarRect = avatar.getBoundingClientRect()
      const accentProbe = document.createElement('span')
      accentProbe.style.backgroundColor = 'var(--accent)'
      document.body.append(accentProbe)
      const accentBackground = getComputedStyle(accentProbe).backgroundColor
      accentProbe.remove()
      return {
        rowWidth: rowRect.width,
        rowHeight: rowRect.height,
        avatarWidth: avatarRect.width,
        avatarHeight: avatarRect.height,
        rowRadius: getComputedStyle(row).borderRadius,
        avatarRadius: getComputedStyle(avatar).borderRadius,
        avatarBackground: getComputedStyle(avatar).backgroundColor,
        accentBackground,
        avatarBorderWidth: getComputedStyle(avatar).borderWidth,
        cursor: getComputedStyle(row).cursor,
      }
    })
    expect(accountAvatarGeometry.rowWidth).toBe(accountAvatarGeometry.rowHeight)
    expect(accountAvatarGeometry.avatarWidth).toBe(accountAvatarGeometry.avatarHeight)
    expect(accountAvatarGeometry.rowWidth).toBe(38)
    expect(accountAvatarGeometry.avatarWidth).toBe(28)
    expect(accountAvatarGeometry.avatarBackground).toBe(accountAvatarGeometry.accentBackground)
    expect(accountAvatarGeometry.avatarBorderWidth).toBe('0px')
    expect(accountAvatarGeometry.rowRadius).toBe('10px')
    expect(accountAvatarGeometry.avatarRadius).toBe('50%')
    expect(accountAvatarGeometry.cursor).toBe('pointer')
    await window.locator('.browser-toggle').hover()
    await window.waitForTimeout(200)
    const browserHoverBackground = await window.locator('.browser-toggle').evaluate((button) => (
      ({
        backgroundColor: getComputedStyle(button).backgroundColor,
        borderColor: getComputedStyle(button).borderColor,
      })
    ))
    await window.locator('.sidebar-visibility-toggle').hover()
    await window.waitForTimeout(200)
    const leftControlHoverBackground = await window.locator('.sidebar-visibility-toggle').evaluate((button) => (
      getComputedStyle(button).backgroundColor
    ))
    expect(browserHoverBackground.backgroundColor).toBe(leftControlHoverBackground)
    await window.locator('.account-row').hover()
    await window.waitForTimeout(200)
    const accountHoverChrome = await window.locator('.account-row').evaluate((button) => ({
      backgroundColor: getComputedStyle(button).backgroundColor,
      borderColor: getComputedStyle(button).borderColor,
      borderRadius: getComputedStyle(button).borderRadius,
    }))
    expect(accountHoverChrome.backgroundColor).toBe(browserHoverBackground.backgroundColor)
    expect(accountHoverChrome.borderColor).toBe('rgba(0, 0, 0, 0)')
    expect(browserHoverBackground.borderColor).toBe('rgba(0, 0, 0, 0)')
    expect(accountHoverChrome.borderRadius).toBe('10px')
    const browserIconBox = await window.locator('.browser-toggle svg').boundingBox()
    if (browserIconBox === null) throw new Error('Browser icon is not visible')
    expect(browserIconBox.width).toBe(19)
    await window.screenshot({ path: 'test-results/barn-account-hover.png', fullPage: true })
    const promptToolCursor = await window.locator('.prompt-bar__tool').first().evaluate((button) => (
      getComputedStyle(button).cursor
    ))
    expect(promptToolCursor).toBe('pointer')
    await expect(window.getByRole('button', { name: /New session/i })).toHaveCount(0)
    await expect(window.locator('.session-row')).toHaveCount(0)
    await expect(window.locator('.today-panel')).toBeVisible()
    await expect(window.locator('.task-rail')).toBeVisible()
    const readPalette = () => window.evaluate(() => {
      const background = document.createElement('span')
      const foreground = document.createElement('span')
      const accent = document.createElement('span')
      background.style.backgroundColor = 'var(--palette-background)'
      foreground.style.color = 'var(--palette-foreground)'
      accent.style.backgroundColor = 'var(--accent)'
      document.body.append(background, foreground, accent)
      const value = {
        background: getComputedStyle(background).backgroundColor,
        foreground: getComputedStyle(foreground).color,
        accent: getComputedStyle(accent).backgroundColor,
      }
      background.remove()
      foreground.remove()
      accent.remove()
      return value
    })
    expect(await readPalette()).toEqual({
      background: 'rgb(255, 255, 255)',
      foreground: 'rgb(10, 10, 12)',
      accent: 'rgb(47, 117, 195)',
    })

    await window.evaluate(async () => {
      await globalThis.window.barn.tasks.create({
        title: 'Review the launch checklist',
        origin: 'user',
        status: 'proposed',
        attachments: [{
          name: 'launch-checklist.md',
          path: '/tmp/launch-checklist.md',
          size: 512,
          kind: 'file',
        }, {
          name: 'CommandPalette.tsx',
          path: '/tmp/CommandPalette.tsx',
          size: 4096,
          kind: 'file',
        }, {
          name: 'barn-command-palette-compact.png',
          path: '/tmp/barn-command-palette-compact.png',
          size: 8192,
          kind: 'file',
        }],
      })
      await globalThis.window.barn.tasks.create({
        title: 'Prepare the Monday briefing',
        origin: 'automation',
        status: 'proposed',
      })
    })
    await expect(window.locator('.task-rail')).toContainText('Review the launch checklist')

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(980, 680)
    })
    await window.waitForTimeout(250)
    await window.getByRole('button', { name: /Search Barn/ }).click()
    const palette = window.getByRole('dialog', { name: 'Search Barn' })
    await expect(palette).toBeVisible()
    const commandSearch = palette.getByRole('searchbox')
    await expect(commandSearch).toBeFocused()
    await expect(palette.locator('.command-search-row kbd')).toHaveCount(0)
    await expect(palette.locator('.command-search-row')).toHaveCSS('box-shadow', 'none')
    await expect(palette.locator('.command-section-title').filter({ hasText: 'Quick actions' })).toBeVisible()
    await expect(palette.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true')
    await expect(palette.getByRole('tab', { name: 'All' })).toHaveCSS('cursor', 'pointer')
    const commandRows = palette.getByRole('option')
    await expect(commandRows.first()).toHaveAttribute('aria-selected', 'true')
    await commandSearch.press('ArrowDown')
    await expect(commandRows.nth(1)).toHaveAttribute('aria-selected', 'true')
    await palette.getByRole('tab', { name: 'Actions' }).click()
    await expect(palette.getByRole('option', { name: /Back to Barn/ })).toBeVisible()
    await expect(palette.getByRole('option')).toHaveCount(1)
    await commandSearch.fill('missing action')
    await expect(palette.getByText('No matching results')).toBeVisible()
    await palette.getByRole('tab', { name: 'All' }).click()
    await commandSearch.fill('launch-checklist')
    await expect(palette.getByRole('option', { name: /launch-checklist\.md/ })).toBeVisible()
    await commandSearch.fill('')
    await palette.getByRole('tab', { name: 'All' }).click()
    await expect(palette.locator('.command-section-title').filter({ hasText: 'Tasks' })).toBeVisible()
    await expect(palette.locator('.command-section-title').filter({ hasText: 'Recent files' })).toBeVisible()
    await expect(palette.getByRole('option', { name: /Review the launch checklist/ }).first()).toBeVisible()
    await expect(palette.getByRole('option', { name: /launch-checklist\.md/ })).toBeVisible()
    await expect(palette.locator('.command-row-meta')).toHaveCount(0)
    const markdownFileRow = palette.locator('.command-row[data-file-kind="text"]', { hasText: 'launch-checklist.md' })
    await expect(markdownFileRow).toBeVisible()
    await expect(markdownFileRow).toHaveAttribute('data-single-line', 'true')
    await expect(markdownFileRow.locator('small')).toHaveCount(0)
    await expect(palette.locator('.command-row[data-file-kind="code"]', { hasText: 'CommandPalette.tsx' })).toBeVisible()
    await expect(palette.locator('.command-row[data-file-kind="image"]', { hasText: 'barn-command-palette-compact.png' })).toBeVisible()
    const allHeight = await palette.evaluate((element) => element.getBoundingClientRect().height)
    await palette.getByRole('tab', { name: 'Tasks' }).click()
    const tasksHeight = await palette.evaluate((element) => element.getBoundingClientRect().height)
    expect(Math.abs(allHeight - tasksHeight)).toBeLessThanOrEqual(1)
    await palette.getByRole('tab', { name: 'All' }).click()
    await window.waitForTimeout(250)
    const commandLayout = await window.evaluate(() => {
      const topbar = document.querySelector<HTMLElement>('.app-topbar')!.getBoundingClientRect()
      const backdropElement = document.querySelector<HTMLElement>('.command-backdrop')!
      const backdrop = backdropElement.getBoundingClientRect()
      const paletteRect = document.querySelector<HTMLElement>('.command-palette')!.getBoundingClientRect()
      const topbarHit = document.elementFromPoint(topbar.left + topbar.width / 2, topbar.top + topbar.height / 2)
      return {
        topbarBottom: topbar.bottom,
        backdropTop: backdrop.top,
        backdropBottom: backdrop.bottom,
        topbarMasked: topbarHit?.closest('.command-backdrop') === backdropElement,
        paletteTop: paletteRect.top,
        paletteBottom: paletteRect.bottom,
        viewportHeight: document.documentElement.clientHeight,
      }
    })
    expect(commandLayout.backdropTop).toBe(0)
    expect(commandLayout.backdropBottom).toBe(commandLayout.viewportHeight)
    expect(commandLayout.topbarMasked).toBe(true)
    expect(commandLayout.paletteTop).toBeGreaterThan(commandLayout.topbarBottom)
    expect(commandLayout.paletteBottom).toBeLessThanOrEqual(commandLayout.viewportHeight)
    await window.screenshot({ path: 'test-results/barn-command-palette-compact.png', fullPage: true })
    await palette.getByRole('button', { name: 'Close' }).click()
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1440, 900)
    })
    await window.waitForTimeout(250)

    await window.locator('.account-row').click()
    await expect(window.getByRole('menuitem', { name: 'Settings' })).toBeVisible()
    await expect(window.getByRole('menuitem', { name: 'Interface language' })).toBeVisible()
    await expect(window.getByRole('menuitem', { name: /Models/i })).toHaveCount(0)
    await window.getByRole('menuitem', { name: 'Settings' }).click()
    await window.getByRole('button', { name: 'Models', exact: true }).click()
    await expect(window.getByRole('heading', { name: 'Models and API', level: 1 })).toBeVisible()
    await expect(window.getByText('Configured models')).toBeVisible()
    await expect(window.getByRole('button', { name: 'Add provider' })).toBeVisible()

    await expect(window.locator('html')).toHaveAttribute('data-theme', /^(light|dark)$/)
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    await expect(window.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect(await readPalette()).toEqual({
      background: 'rgb(10, 10, 12)',
      foreground: 'rgb(247, 247, 248)',
      accent: 'rgb(115, 169, 232)',
    })
    await window.getByRole('button', { name: /Search Barn/ }).click()
    await expect(palette).toBeVisible()
    await window.waitForTimeout(200)
    await window.screenshot({ path: 'test-results/barn-command-palette-dark.png', fullPage: true })
    await palette.getByRole('button', { name: 'Close' }).click()
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
    await expect(window.locator('html')).toHaveAttribute('data-theme', 'light')
    await window.screenshot({ path: 'test-results/barn-personal-secretary.png', fullPage: true })
  } finally {
    await app.close()
  }
})

test('navigates app history and toggles the sidebar from the top bar', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-navigation-e2e-'))
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...inheritedEnv,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      BARN_USER_DATA_DIR: userData,
      BARN_UI_LANGUAGE: 'en',
    },
  })

  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await enterWorkspace(page)

    const shell = page.locator('.app-shell')
    const back = page.getByRole('button', { name: 'Back', exact: true })
    const forward = page.getByRole('button', { name: 'Forward', exact: true })
    const hideSidebar = page.getByRole('button', { name: 'Hide sidebar', exact: true })
    const dock = page.locator('.app-rail .dock')

    await expect(dock).not.toHaveAttribute('data-hidden', '')
    await expect(back).toBeDisabled()
    await expect(forward).toBeDisabled()
    await expect(hideSidebar).toBeVisible()

    const topbarChrome = await page.evaluate(() => {
      const sidebarStyle = getComputedStyle(document.querySelector<HTMLElement>('.sidebar-visibility-toggle')!)
      const disabledBackStyle = getComputedStyle(document.querySelector<HTMLElement>('.history-back')!)
      return {
        sidebar: {
          backgroundColor: sidebarStyle.backgroundColor,
          borderRadius: sidebarStyle.borderRadius,
        },
        disabledBack: {
          backgroundColor: disabledBackStyle.backgroundColor,
          borderColor: disabledBackStyle.borderColor,
        },
      }
    })
    expect(topbarChrome.sidebar.borderRadius).toBe('999px')
    expect(topbarChrome.sidebar.backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(topbarChrome.disabledBack.backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(topbarChrome.disabledBack.borderColor).toBe('rgba(0, 0, 0, 0)')

    await hideSidebar.hover()
    await page.waitForTimeout(200)
    const hoverChrome = await page.evaluate(() => {
      const sidebarStyle = getComputedStyle(document.querySelector<HTMLElement>('.sidebar-visibility-toggle')!)
      return {
        backgroundColor: sidebarStyle.backgroundColor,
        borderColor: sidebarStyle.borderColor,
        borderRadius: sidebarStyle.borderRadius,
      }
    })
    expect(hoverChrome.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    expect(hoverChrome.borderColor).toBe('rgba(0, 0, 0, 0)')
    expect(hoverChrome.borderRadius).toBe('999px')
    await page.screenshot({ path: 'test-results/barn-topbar-circular-controls.png', fullPage: true })

    await page.mouse.move(720, 420)
    await page.locator('.nav-tasks').hover()
    await expect.poll(() => page.evaluate(() => {
      const item = document.querySelector<HTMLElement>('.nav-tasks')!.getBoundingClientRect()
      const workspace = document.querySelector<HTMLElement>('[data-testid="workspace-shell"]')!.getBoundingClientRect()
      const x = Math.max(workspace.left + 2, item.left + 1)
      const y = item.top + item.height / 2
      const topElement = document.elementFromPoint(x, y)
      return item.right > workspace.left
        && topElement !== null
        && topElement.closest('.dock') !== null
    })).toBe(true)
    await page.screenshot({ path: 'test-results/barn-dock-hover-layering.png', fullPage: true })

    await page.locator('.nav-tasks').click()
    await expect(page.locator('.task-center')).toBeVisible()
    await expect(back).toBeEnabled()
    await expect(forward).toBeDisabled()

    await back.click()
    await expect(page.locator('.secretary-presence')).toBeVisible()
    await expect(forward).toBeEnabled()

    await forward.click()
    await expect(page.locator('.task-center')).toBeVisible()

    await hideSidebar.click()
    await expect(shell).toHaveClass(/sidebar-collapsed/)
    const showSidebar = page.getByRole('button', { name: 'Show sidebar', exact: true })
    await expect(showSidebar).toBeVisible()
    await expect(page.locator('#app-sidebar')).toBeHidden()
    const workspaceBox = await page.getByTestId('workspace-shell').boundingBox()
    const shellBox = await shell.boundingBox()
    if (workspaceBox === null || shellBox === null) throw new Error('Workspace shell is not visible')
    const leftGutter = workspaceBox.x - shellBox.x
    const rightGutter = shellBox.x + shellBox.width - (workspaceBox.x + workspaceBox.width)
    expect(leftGutter).toBeGreaterThanOrEqual(7)
    expect(Math.abs(leftGutter - rightGutter)).toBeLessThanOrEqual(1)
    expect(workspaceBox.width).toBeGreaterThan(shellBox.width - 20)
    await page.screenshot({ path: 'test-results/barn-topbar-sidebar-hidden.png', fullPage: true })

    await showSidebar.click()
    await expect(shell).not.toHaveClass(/sidebar-collapsed/)
    await expect(page.locator('#app-sidebar')).toBeVisible()
    await expect(dock).not.toHaveAttribute('data-hidden', '')

    const leadingOrder = await page.evaluate(() => {
      const sidebar = document.querySelector<HTMLElement>('.sidebar-visibility-toggle')!.getBoundingClientRect()
      const historyBack = document.querySelector<HTMLElement>('.history-back')!.getBoundingClientRect()
      const historyForward = document.querySelector<HTMLElement>('.history-forward')!.getBoundingClientRect()
      return [sidebar, historyBack, historyForward].map((box) => ({
        left: box.left,
        right: box.right,
      }))
    })
    for (let index = 1; index < leadingOrder.length; index += 1) {
      expect(leadingOrder[index]!.left).toBeGreaterThan(leadingOrder[index - 1]!.right)
    }
    const trailingOrder = await page.evaluate(() => {
      const browser = document.querySelector<HTMLElement>('.browser-toggle')!.getBoundingClientRect()
      const account = document.querySelector<HTMLElement>('.account-row')!.getBoundingClientRect()
      return {
        browserRight: browser.right,
        accountLeft: account.left,
      }
    })
    expect(trailingOrder.accountLeft).toBeGreaterThan(trailingOrder.browserRight)

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(980, 680)
    })
    await page.waitForTimeout(250)
    const compactTopbar = await page.evaluate(() => {
      const leading = document.querySelector<HTMLElement>('.app-topbar-leading')!.getBoundingClientRect()
      const search = document.querySelector<HTMLElement>('.app-topbar .secretary-search')!.getBoundingClientRect()
      const actions = document.querySelector<HTMLElement>('.app-topbar-actions')!.getBoundingClientRect()
      return {
        leading: { left: leading.left, right: leading.right },
        search: { left: search.left, right: search.right },
        actions: { left: actions.left, right: actions.right },
      }
    })
    expect(compactTopbar.leading.right).toBeLessThan(compactTopbar.search.left)
    expect(compactTopbar.search.right).toBeLessThan(compactTopbar.actions.left)
    await page.screenshot({ path: 'test-results/barn-topbar-navigation-compact.png', fullPage: true })

    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setSize(1440, 900)
    })
    await page.waitForTimeout(250)
    await page.screenshot({ path: 'test-results/barn-topbar-navigation.png', fullPage: true })
  } finally {
    await app.close()
  }
})

test('does not persist a Session before the first message and exposes no Session management', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-empty-session-e2e-'))
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...inheritedEnv,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      BARN_USER_DATA_DIR: userData,
      BARN_UI_LANGUAGE: 'en',
    },
  })

  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await enterWorkspace(page)
    await expect(page.getByRole('button', { name: /New session/i })).toHaveCount(0)
    await expect(page.locator('.session-row')).toHaveCount(0)
    await expect(page.locator('.secretary-presence')).toBeVisible()
    expect(await page.evaluate(() => window.barn.sessions.list())).toHaveLength(0)

    await page.locator('.account-row').click()
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    await expect(page.getByRole('searchbox', { name: 'Search settings' })).toBeVisible()
    await expect(page.getByText('Archived chats', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'General', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('button', { name: 'Memory', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Models', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Diagnostics', exact: true })).toBeVisible()
    const settingsNav = page.locator('.settings-page-nav')
    await expect(settingsNav.getByRole('button', { name: 'Plugins', exact: true })).toHaveCount(0)
    await expect(settingsNav.getByRole('button', { name: 'Local sources', exact: true })).toHaveCount(0)
  } finally {
    await app.close()
  }
})


test('applies and persists a Simplified Chinese language preference', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'barn-desktop-language-e2e-'))
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  )
  const launch = (language: 'en' | 'zh-CN') => electron.launch({
    args: ['.'],
    env: {
      ...inheritedEnv,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      BARN_USER_DATA_DIR: userData,
      BARN_UI_LANGUAGE: language,
    },
  })

  const app = await launch('en')
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await enterWorkspace(page)
    await page.evaluate(() => window.localStorage.setItem('barn.language', 'zh-CN'))
    await page.reload()

    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
    await expect(page.getByRole('heading', { name: '你起个头，剩下的交给 Barn' })).toBeVisible()
    await expect(page.getByLabel('给 Barn 发消息')).toBeVisible()
    await expect(page.getByRole('button', { name: '主页' })).toBeVisible()

    await page.locator('.account-row').click()
    await page.getByRole('menuitem', { name: '界面语言' }).click()
    const submenu = page.locator('.language-submenu')
    await expect(submenu).toBeVisible()
    const languageSubmenuMotion = await submenu.evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        className: element.className,
        animationName: style.animationName,
        animationDuration: Number.parseFloat(style.animationDuration),
      }
    })
    expect(languageSubmenuMotion.className).toContain('secondary-menu')
    expect(languageSubmenuMotion.animationName).toContain('secondary-menu-enter')
    expect(languageSubmenuMotion.animationDuration).toBeGreaterThan(0)
    const submenuBounds = await submenu.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      return {
        left: bounds.left,
        right: bounds.right,
        top: bounds.top,
        bottom: bounds.bottom,
        viewportWidth: document.documentElement.clientWidth,
        viewportHeight: document.documentElement.clientHeight,
      }
    })
    expect(submenuBounds.left).toBeGreaterThanOrEqual(11.5)
    expect(submenuBounds.top).toBeGreaterThanOrEqual(11.5)
    expect(submenuBounds.right).toBeLessThanOrEqual(submenuBounds.viewportWidth - 11.5)
    expect(submenuBounds.bottom).toBeLessThanOrEqual(submenuBounds.viewportHeight - 11.5)
    await page.screenshot({ path: 'test-results/barn-desktop-zh-CN.png', fullPage: true })
  } finally {
    await app.close()
  }

  const restoredApp = await launch('zh-CN')
  try {
    const page = await restoredApp.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await enterWorkspace(page)
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
    await expect(page.getByRole('heading', { name: '你起个头，剩下的交给 Barn' })).toBeVisible()
  } finally {
    await restoredApp.close()
  }
})
