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

## Networking

By default, `network: 'device'` sends real HTTP and HTTPS requests from Node.
Set `network: 'none'` for offline tests, or supply a function to handle every
request inside the test. An unmatched request fails and logs its method and URL.
There is no fallback to the internet.

```ts
petasos({
  platform: 'android',
  bundle: './app.hbc',
  network(request) {
    if (request.url === 'https://example.test/items')
      return Response.json(['Apple', 'Pear'], { headers: { 'x-petasos-delay': '1500' } })
  },
})
```

The handler receives a standard Request and may return a Response or a promise.
Petasos removes `x-petasos-delay` and delivers the response after that many
virtual milliseconds. Before advancing time on a poll, the engine waits up to
300 real milliseconds for pending answers. Responses are buffered. There is no
device cookie jar, HTTP cache, file upload from a URI or WebSocket connection.
Nitro storage and prefetch entries live only for the host process.

From the repository root, run `node test/network.mjs` for the protocol check.
With both sample bundles built, run
`cd engine/example && ../node_modules/.bin/e2e run --config network.config.ts`.
The development runner in `src/run.mjs` accepts a named `network` function
export from a flow file and defaults to offline.
