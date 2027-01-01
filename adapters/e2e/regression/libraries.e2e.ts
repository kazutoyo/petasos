import {test, expect, beforeEach} from 'e2e'

beforeEach(async ({app}) => { await app.restart() })

test('tabs switch and a modal returns to the pushed article', async ({screen, app}) => {
  const id = (name: string) => screen.getByTestId(name)
  await id('Navigation').tap()
  await id('saved').tap()
  await expect(screen.getByText('Saved articles')).toBeVisible()
  await expect(id('details')).toBeHidden()
  await id('feed').tap()
  await id('details').tap()
  const article = screen.getByText('Article 42')
  await expect(article).toBeVisible()
  await id('share').tap()
  await id('dismiss').tap()
  await expect(id('dismiss')).toBeHidden()
  await expect(article).toBeVisible()
  await id('return').tap()
  await expect(id('details')).toBeVisible()
  await expect(article).toBeHidden()
  await app.screenshot('library')
})

test('a pan finishes a Reanimated transition', async ({screen, app}) => {
  await screen.getByTestId('Motion').tap()
  await expect(screen.getByText('Drag right')).toBeVisible()
  await screen.getByTestId('track').swipe({direction: 'left', momentum: 'fast'})
  await expect(screen.getByText('Drag complete')).toBeVisible()
  await app.screenshot('motion')
})
