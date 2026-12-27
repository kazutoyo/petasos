# Security

Please report a vulnerability [privately on GitHub](https://github.com/kazutoyo/petasos/security/advisories/new), not in a public issue. Only the latest version on npm gets fixes.

## How petasos reaches you

- **The npm package** has no dependencies and no install scripts. GitHub Actions publishes each version without a stored token ([workflow](.github/workflows/npm.yml)), after its tests passed and a maintainer approved the job on GitHub. Version 0.0.1 was published by hand.
- **The compiled host** is built by [GitHub Actions](.github/workflows/host.yml) and attached to a GitHub release. The npm package contains its SHA-256, and petasos does not unpack a download with another one.

## What petasos runs

petasos runs your app's JavaScript, `petasos/bundle.sh` and `petasos/network.mts` with your permissions, and it is not a sandbox. Only use it with code that you trust. The app's requests do not leave the computer unless you set `network: 'device'`.
