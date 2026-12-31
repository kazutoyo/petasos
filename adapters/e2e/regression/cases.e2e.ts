import { beforeEach, test, expect } from 'e2e'

beforeEach(async ({ app }) => { await app.restart() })

test('native edits survive rerenders and controlled edits are transformed', async ({ app, screen }) => {
  await screen.getByTestId('Inputs').tap()
  const draft = screen.getByTestId('draft')
  await expect(draft).toHaveValue('Start')
  await draft.fill('雪と雨')
  const code = screen.getByTestId('code')
  await code.fill('abc')
  await expect(code).toHaveValue('ABC')
  await expect(draft).toHaveValue('雪と雨')
  await draft.clear()
  await expect(draft).toHaveValue('')
  await screen.getByTestId('back').tap()
  await screen.getByTestId('Inputs').tap()
  await expect(draft).toHaveValue('Start')
  await app.screenshot('inputs')
})

test('password is searchable only while revealed', async ({ app, screen }) => {
  await screen.getByTestId('Inputs').tap()
  await screen.getByTestId('password').fill('tea123')
  const secret = screen.getByDisplayValue('tea123')
  await expect(secret).toBeHidden()
  await screen.getByTestId('toggle').tap()
  await expect(secret).toBeVisible()
  await screen.getByTestId('toggle').tap()
  await expect(secret).toBeHidden()
  await app.screenshot('masked')
})

test('scrolling a sibling on touch-down delivers exactly one press', async ({ app, screen }) => {
  await screen.getByTestId('Presses').tap()
  await screen.getByTestId('next').tap()
  await expect(screen.getByText('Page 2 · Presses 1')).toBeVisible()
  await screen.getByTestId('next').tap()
  await expect(screen.getByText('Page 3 · Presses 2')).toBeVisible()
  await app.screenshot('presses')
})

test('a delayed page becomes reachable after the initial list ends', async ({ app, screen }) => {
  await screen.getByTestId('Pages').tap()
  await expect(screen.getByText('Loading page 2')).toBeVisible()
  const rows = screen.getByTestId('rows')
  await rows.swipe({ direction: 'down' })
  await expect(screen.getByTestId('row-5')).toBeInViewport()
  const item = screen.getByTestId('row-20')
  await expect(screen.getByText('Page 2 ready')).toBeVisible({ timeout: 6000 })
  await rows.scrollUntilVisible(item)
  // Visibility alone leaves the scroll offset dependent on the last swipe's momentum.
  // Anchor both engines at the bottom before tapping the still-visible target.
  await rows.swipe({ direction: 'down', momentum: 'fast' })
  await expect(screen.getByTestId('row-23')).toBeInViewport()
  await item.tap()
  await expect(screen.getByText('Selected Item 20')).toBeVisible()
  await app.screenshot('pages')
})
