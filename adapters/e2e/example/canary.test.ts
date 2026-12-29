import { test, expect } from 'e2e'

test('exercises runtime contracts, native animation, ImageLoader, boundary swipes, and responder touch coords', async ({ screen }) => {
  await expect(screen.getByText('Runtime: active / ok')).toBeVisible()
  await expect(screen.getByText('Anim: done')).toBeVisible()
  await expect(screen.getByText('Image: 60x40 (prefetched)')).toBeVisible()

  await screen.getByTestId('short-list').swipe({ direction: 'down' })
  await screen.getByTestId('short-list').swipe({ direction: 'down' })
  await screen.getByTestId('short-list').swipe({ direction: 'down' })

  await screen.getByTestId('touch-pad').tap()
  await expect(screen.getByText('Touch: ok')).toBeVisible()
})
