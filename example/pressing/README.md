# Pressing

A small React Native record shop for trying Petasos sessions. Browse 16 fictional records, open a sleeve and add it to the bag. The artwork uses React Native views. No image server, account or payment service is involved.

## Run the demo

From the repository root, using the [supported Node.js and host platforms](../../README.md):

```sh
cd example/pressing
npm ci
npm start
```

Leave this terminal running. The first launch downloads the host and bundles the app with Metro. For Android, use `npx petasos serve --platform android` instead of `npm start`.

In a second terminal, start from the repository root:

```sh
cd example/pressing
npm run demo
```

The [script](demo.sh) starts from a fresh catalog with an empty bag. It finds *Soft Focus*, opens the detail screen, adds the record and waits for `Bag (1)`. Look for these lines in the diff:

```diff
- text "Bag (0)"
+ text "Bag (1)"
```

Open `petasos/build/catalog.png`, `detail.png` and `bag.png` in the same directory to compare the screens. The script overwrites these files on each run.

## Try the commands yourself

Start with a fresh session, or run `npx petasos reload` and wait for the catalog to appear in the first terminal. Run these commands in the second terminal:

```sh
npx petasos snapshot -i
npx petasos scroll until "Soft Focus" -i
npx petasos tap "Soft Focus"
npx petasos wait --idle
npx petasos scroll until "Add to bag"
npx petasos wait "Add to bag" --enabled
npx petasos tap "Add to bag" --diff
npx petasos tap Close -i
npx petasos close
```

You can replace the label in a tap command with the reference printed by the latest snapshot, such as `@e12`. References can change with the platform and screen state. The sample adds a Close button to the video demo so you can return to the catalog and pick another record.
