# petasos for e2e

Use Node 24 and a local checkout with the host built by `scripts/setup.sh`.
Install the engine dependencies and link the checkout into your app.
Keep the link so Node can strip TypeScript outside `node_modules`.

```sh
npm install --prefix ../petasos/engine
npm install -D e2e@0.26.1 @e2e-dev/core@0.26.1 ../petasos/engine
```

Point the engine at a React Native bundle containing the petasos driver.

```ts
// e2e.config.ts
import { petasos } from 'petasos'

export default {
  targets: [{
    name: 'android',
    engine: petasos({
      bundle: './build/app.android.bundle',
      platform: 'android',
      device: { width: 411, height: 923, scale: 2.625 },
    }),
  }],
}
```

```ts
// tests/login.e2e.ts
import { test, expect } from 'e2e'

test('sign in', async ({ screen }) => {
  await screen.getByLabel('Email').fill('alex@example.com')
  await screen.getByTestId('login').tap()
  await expect(screen.getByText('Cart: 0')).toBeVisible()
})
```

Run `npx e2e run`. Each attempt gets a fresh process and storage directory.
`app.restart()` preserves storage and `app.clearState()` empties it.

Set `PETASOS_RN` to use a different React Native checkout, or pass `tester`
for a custom executable. Use `appKey` to select a registered app and `env`
for host environment variables. Secure fields omit text and values.
Screenshots do not show the text inside inputs.

Run `npm test` in this directory to check the engine against a fake host.
The script verifies four intentional CLI failures and checks cleanup.
