import { test, expect } from 'e2e'

test('loads a list after retrying a failed request', async ({ screen }) => {
  await expect(screen.getByText('Loading')).toBeVisible()
  await screen.getByTestId('retry').tap()
  await expect(screen.getByText('Loading')).toBeVisible()
  await expect(screen.getByText('Pear')).toBeVisible()
})
