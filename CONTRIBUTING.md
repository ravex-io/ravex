# Contributing to Ravex

First off, thank you for considering contributing to Ravex! It's people like you that make Ravex a robust and developer-friendly real-time chat system.

This document outlines the architecture of the monorepo, how the different packages connect, and the workflow for making changes.

## Architecture Overview

Ravex is organized as a monorepo using `pnpm` workspaces. It consists of four main packages that work together to provide an end-to-end typed chat experience:

### 1. `@ravex/types` (`packages/types`)
This is the **single source of truth** for the entire platform. It contains:
- Core data models (`User`, `Room`, `Message`).
- Socket event mappings (`ClientToServerEvents` and `ServerToClientEvents`).
- All payload types used by both the client and server.
**Note**: If you add a new feature or event, you *must* start by defining its types here.

### 2. `@ravex/server` (`packages/server`)
The backend engine. It exports the `ChatEngine` class, which takes a standard HTTP server and turns it into a socket powerhouse.
Internally, it is broken down into:
- **Core Managers** (`RoomManager`, `UserManager`): Handle state and memory.
- **Handlers** (`MessageHandler`, `PresenceHandler`, `TypingHandler`): Manage the business logic for specific domains.
- **Middleware** (`RateLimiter`): Protects against spam.

### 3. `@ravex/client` (`packages/client`)
The frontend SDK. It wraps `socket.io-client` in a modern, developer-friendly class (`ChatClient`).
- **Promise-based API**: Instead of firing an event and listening for a callback, the client wraps `socket.emit` with acknowledgments into native Promises (e.g., `await client.sendMessage(...)`).
- **Listeners**: Exposes clean, typed methods for subscribing to server streams (e.g., `client.onMessage(callback)`).

### 4. `@ravex/tests` (`packages/tests`)
A fully-isolated, black-box integration test suite powered by **Vitest**.
Instead of mocking the server or client, the test suite imports both packages organically, spins up real HTTP servers on ephemeral ports, connects real clients, and tests the physical wire transfer.

---

## Development Setup

### Prerequisites
- [Node.js](https://nodejs.org/) 22.13 or newer, which pnpm 11 needs
- [pnpm](https://pnpm.io/) 11 (`package.json` sets the exact version)

### Installation
Clone the repo and install dependencies across all workspaces:

```bash
git clone https://github.com/ravex-io/ravex.git
cd ravex
pnpm install
```

### Building the Code
Because the packages depend on each other (e.g., `server` depends on `types`), you must build the monorepo before testing changes:

```bash
pnpm build
```
This command uses `tsup` to compile ESM/CJS bundles and TypeScript declaration files for all packages simultaneously.

---

## Workflow for Making Changes

1. **Update Types First**: If your change involves new data or new socket events, add them to `@ravex/types` first. Run `pnpm build` so the other packages can see your new types.
2. **Implement Server Logic**: Add the handling logic in `@ravex/server`.
3. **Implement Client API**: Expose the new functionality in `@ravex/client`.
4. **Write Tests**: Open `packages/tests/src/` and write integration tests for your new feature. Ensure the feature behaves correctly under real network conditions.
5. **Verify**:
   ```bash
   pnpm check
   ```
   This builds the packages, typechecks all source and tests, rejects lint warnings, checks formatting, and runs the full integration suite. To run only the tests, use `pnpm build && pnpm test`, because the tests run against the built packages.

---

## Linting & Formatting

Ravex uses **Oxlint** and **Oxfmt** for lightning-fast code analysis and formatting. The codebase is configured strictly—you must resolve all warnings and formatting issues before committing.

```bash
# Check for linting errors
pnpm lint

# Auto-format all code
pnpm format
```

### TypeScript Constraints
- **No `any`**: The `tsconfig.json` files are incredibly strict. Do not use `any`. Use `unknown` if a type is truly dynamic, or properly genericize your functions.
- **No Magic Numbers**: Production constants must be extracted and named clearly. Test fixtures may use literal inputs and expected values so each scenario is readable in place.
- **Test lint rules**: Tests allow setup variables initialized by lifecycle hooks, function declarations, async adapter stubs, and long scenario callbacks. Type safety, unused-variable checks, and all other correctness rules still apply.

---

## Pull Request Guidelines

- Ensure `pnpm test` passes completely (100% success rate required).
- If adding a new feature, write the corresponding integration tests in the `@ravex/tests` package.
- If altering public APIs, update the respective `README.md` files.
- Document any breaking changes in the PR description.

---

## Releasing

Releases are cut from `main` by pushing a version tag. The [Release workflow](.github/workflows/release.yml) builds and tests the repo, publishes `@ravex/server`, `@ravex/client`, and `@ravex/init` to npm, and creates a GitHub Release from the matching `CHANGELOG.md` section.

1. Set the same `version` in `packages/server/package.json`, `packages/client/package.json`, and `packages/init/package.json`.
2. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` and add a fresh `## [Unreleased]` above it.
3. Commit to `main`, then tag and push:
   ```bash
   git tag vX.Y.Z
   git push origin main vX.Y.Z
   ```

The workflow stops before publishing if the tag doesn't match all public package versions, or if `CHANGELOG.md` has no section for that version. A pre-release version such as `v0.3.0-beta.1` is published under the `next` npm tag and marked as a pre-release on GitHub. If a run fails partway, re-run it: packages already on npm are skipped.

### One-time setup: npm trusted publishing

The workflow signs in to npm with OIDC instead of a stored token, so each package must trust it once. This needs npm 11.15 or newer and 2FA on your npm account. Run these from outside the repo, because `devEngines` makes npm refuse to run inside it:

```bash
npm trust github @ravex/server --repo ravex-io/ravex --file release.yml --allow-publish
npm trust github @ravex/client --repo ravex-io/ravex --file release.yml --allow-publish
npm trust github @ravex/init --repo ravex-io/ravex --file release.yml --allow-publish
```

For the first `@ravex/init` release, a maintainer with write access to the npm scope should pack it with `pnpm --filter @ravex/init pack` and run `npm publish /path/to/ravex-init-X.Y.Z.tgz --access public` from outside this repo. Then configure its trusted publisher for later releases.

Alternatively, on npmjs.com open each package's **Settings → Trusted Publisher → GitHub Actions** and enter organization `ravex-io`, repository `ravex`, workflow `release.yml`.

Thank you for contributing!
