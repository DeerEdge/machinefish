# machinefish

An IDE for running AI coding agents across your machines.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/demo.png">
  <img alt="machinefish desktop with a demo chat" src=".github/assets/demo-light.png">
</picture>

## Features

- Organize chats, workers, verifiers and terminals by machine and folder.
- Run agents with Claude, Codex or local models, and follow their work from an orchestrator chat.
- Send development work to Codex cloud from a repository on GitHub, once its environment is set there with
  `git config machinefish.codexenv <environment id>`.
- Pair computers over an encrypted peer-to-peer connection, with read, read and share, or full trust access.
- Manage plugins, skills, usage and accounts across your setup.

## Download

Get the latest desktop build from [GitHub Releases](https://github.com/DeerEdge/machinefish/releases/latest).

## Build from source

Requires Node.js 24 and pnpm.

```sh
pnpm install
pnpm build
pnpm -C apps/desktop package
# Or run locally:
pnpm start
```

## How pairing works

Pair your computers in the app to connect them directly over an encrypted link. For each computer, choose whether it can only read, read and share, or have full trust.
