import { test, expect } from 'e2e'

const signIn = async (screen: any) => {
  await screen.getByTestId('email').fill('me@example.com')
  await screen.getByTestId('password').fill('hunter2')
  await screen.getByTestId('login').tap()
  await expect(screen.getByText('Cart: 0')).toBeVisible()
}

test('the login button works once the form is filled in', async ({ screen }) => {
  await expect(screen.getByTestId('login')).toBeDisabled()
  await screen.getByTestId('email').fill('me@example.com')
  await expect(screen.getByTestId('email')).toBeFocused()
  await expect(screen.getByTestId('email')).toHaveValue('me@example.com')
  await expect(screen.getByTestId('login')).toBeDisabled()
  await screen.getByTestId('password').fill('hunter2')
  await screen.getByTestId('login').tap()
  await expect(screen.getByText('Signing in...')).toBeVisible()
  await expect(screen.getByText('Cart: 0')).toBeVisible()
})

test('adds an item from far down the list to the cart', async ({ screen }) => {
  await signIn(screen)
  await screen.getByTestId('list').scrollUntilVisible(screen.getByTestId('row-60'))
  await screen.getByTestId('row-60').tap()
  await expect(screen.getByText('Item 60').last()).toBeVisible()
  await expect(screen.getByText('Ready')).toBeVisible()
  await screen.getByTestId('add').tap()
  await screen.getByTestId('close').tap()
  await expect(screen.getByText('Cart: 1')).toBeVisible()
  await expect(screen.getByTestId('add')).toBeHidden()
})

test('the toast goes away after three seconds', async ({ screen }) => {
  await signIn(screen)
  await expect(screen.getByText('Welcome back')).toBeVisible()
  await expect(screen.getByText('Welcome back')).toBeHidden()
})

test('a restart signs the user out', async ({ app, screen }) => {
  await signIn(screen)
  await app.restart()
  await expect(screen.getByText('Sign in')).toBeVisible()
  await app.screenshot('signed-out')
})
