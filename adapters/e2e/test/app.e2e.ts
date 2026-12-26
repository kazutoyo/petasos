import { test, expect } from 'e2e'

test('timer', async ({ screen }) => {
  await expect(screen.getByRole('button', { name: 'Start' })).toBeVisible()
  await expect(screen.getByTestId('start')).toBeInViewport()
  await screen.swipe({ direction: 'down' })
  await screen.swipe({ from: { x: 20, y: 90 }, to: { x: 20, y: 10 } })
  await screen.getByTestId('start').tap()
  const toast = screen.getByText('Ready')
  await expect(toast).toBeHidden()
  await expect(toast).toBeVisible({ timeout: 850 })
  await expect(toast).toBeHidden({ timeout: 850 })
})

test('storage', async ({ app, screen }) => {
  const email = screen.getByLabel('Email')
  await email.fill('雪@example.com')
  await app.restart()
  await expect(email).toHaveValue('雪@example.com')
  await email.press('Enter')
  await expect(screen.getByLabel('Password')).toBeVisible()
  await expect(screen.getByText('private')).toBeHidden()
  await expect(screen.getByDisplayValue('private')).toBeHidden()
  await app.clearState()
  await expect(email).toHaveValue('')
  await app.screenshot('cleared')
})

test('disabled', async ({ screen }) => { await screen.getByText('Disabled').tap({ timeout: 500 }) })
test('unsupported', async ({ screen }) => { await screen.getByText('Start').hover() })
test('crash', async ({ screen }) => { await screen.getByText('Crash').tap({ timeout: 1000 }) })
test('hang', async ({ screen }) => { await screen.getByText('Hang').tap({ timeout: 500 }) })
test('swallowed', async ({ app, screen }) => {
  await screen.getByText('Lacking').tap().catch(() => {})
  await app.restart()
  await expect(screen.getByText('Start')).toBeVisible()
})
