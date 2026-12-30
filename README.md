# machinefish

An IDE for running AI coding agents across your machines.

**[Download for Mac](https://github.com/DeerEdge/machinefish/releases/latest)** or see the
[website](https://deeredge.github.io/machinefish/). Needs macOS 13 or later. The app isn't signed with Apple yet, so
macOS blocks it the first time: choose Open Anyway in System Settings › Privacy & Security.

![One prompt becomes agents on three computers and in the cloud, side by side](.github/assets/demo.gif)

## Features

- Organize chats, workers, verifiers and terminals by machine and folder.
- Run agents with Claude, Codex or local models, and follow their work from an orchestrator chat.
- Send chats and workers to [Codex or Claude cloud](#cloud-runs).
- Pair computers over an encrypted peer-to-peer connection, with read, read and share, or full trust access.
- Manage plugins, skills, usage and accounts across your setup.

## Build from source

Requires Node.js 24 and pnpm.

```sh
pnpm install
pnpm build
pnpm -C apps/desktop package
# Or run locally:
pnpm start
```

## Cloud runs

Choose Cloud from a trusted machine with a GitHub checkout. Set each provider up once on each computer: press Set up
in Settings › Cloud. It installs the CLIs you're missing, signs you in and shows what's left to do.

- For Codex, that is connecting GitHub in Codex. To use a saved environment in a repository, set
  `git config machinefish.codexenv <environment-id>`.
- For Claude, it is creating a scheduled task per computer with an
  [API trigger](https://code.claude.com/docs/en/routines#add-an-api-trigger). The task sets the model and the
  repositories allowed. Each message starts a new session on the chat's branch. Paired computers can't use the trigger.
- To run Claude on your own machines instead, set `git config machinefish.claudeenv ccpool_…` in the repository to your
  [self-hosted environment](https://code.claude.com/docs/en/self-hosted-environments) ID. Follow-ups use the same session.

Open a Claude session in Claude to read replies or cancel.

Both environments need permission to push the chat's `machinefish/<id>` branch. Codex streams live while connected.
For Claude and disconnected Codex runs, the starting machine checks the branch when it comes back. Each turn asks
for a unique `Machinefish-Run` trailer on the final commit, even an empty commit when nothing changed. Without that
push the chat keeps waiting. Check the provider if it stalls. Stop requests cancellation from a connected Codex
process. While waiting for a push it only stops tracking.

## How pairing works

Pair your computers in the app to connect them directly over an encrypted link. For each computer, choose whether it can only read, read and share, or have full trust.
