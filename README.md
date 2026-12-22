<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/lockup-on-dark.svg">
    <img alt="MOSS" src="assets/brand/lockup-on-light.svg" width="250">
  </picture>
</p>

**MOSS** is for conversations with bots. **MOSS Code** is for coding sessions. The desktop apps run on macOS, Windows and Linux. You can use either app on its own or run both with the same engine.

> **In development.** See the [installation guide](services/site/content/docs/install.md) for system requirements and [CONTRIBUTING.md](CONTRIBUTING.md) for building from source.

## Get started

1. [Connect a model provider](services/site/content/docs/setup.md) with your own sign-in or API key. From a terminal with MOSS running, use `moss login` for ChatGPT or `moss login deepseek` for a DeepSeek key. Run `moss settings` to see [settings by environment](services/site/content/docs/cli.md).
2. In MOSS, [make a bot](services/site/content/docs/first-bot.md). Give it a name, choose [how it looks](services/site/content/docs/faces.md) and tell it what you need. Ask it to [compare web pages](services/site/content/docs/web-fetch.md) or [run a routine](services/site/content/docs/routines.md) and report only when something changes.
3. In MOSS Code, [choose a folder and an agent](services/site/content/docs/moss-code.md). Each session shows its own activity with [your shard](services/site/content/docs/shard.md). Bots and coding agents can [attach files and pictures](services/site/content/docs/reply-files.md) to their replies.

For a job that needs several coding sessions, [create a project](services/site/content/docs/projects.md) and ask the main agent to delegate the work. In MOSS, your first bot can [change settings](services/site/content/docs/settings.md) and [use saved secrets by name](services/site/content/docs/secrets.md). Enter keys and passwords only in the private card when a bot requests them.

## On iPhone and Android

Both phone apps use a [shared core](native/phone-core). Open MOSS for your bots or MOSS Code for coding sessions. The work runs on your own environments. Keep the one you need awake and connected.

[Pair a phone](services/site/content/docs/phones.md) by scanning the code and comparing four words. Confirm on the environment. When you open the second app on the same phone, it joins automatically. To add another host or switch between them, open **Settings** → **This phone** → **Hosts**. The hosts stay separate.

## Your environments and data

[Pair your environments](services/site/content/docs/pairing.md) to let a bot [work across them](services/site/content/docs/computers.md). Ask which one it is using before you start. Files stay where they are until you ask to copy or move them.

Review [approval levels](services/site/content/docs/approvals.md) and [what leaves your environment](services/site/content/docs/privacy.md) before giving a bot access to your work.

## For developers

| Source | What it contains |
| --- | --- |
| [apps/moss](apps/moss) and [apps/desktop](apps/desktop) | MOSS and MOSS Code for desktop |
| [apps/ios](apps/ios) and [apps/android](apps/android) | Both phone apps on each platform |
| [packages/core](packages/core) | The engine, sessions, tools, memory and routines |
| [packages/protocol](packages/protocol) | RPC methods and session events |
| [packages/cli](packages/cli) | The `moss` command and terminal UI |
| [plugins/moss/plugins](plugins/moss/plugins) | Built-in plugins |

Issues and pull requests are welcome. Open an issue first for anything big, send security reports
through [SECURITY.md](SECURITY.md) rather than a public issue, and bring ideas and questions to
[Discussions](https://github.com/waifucave/moss/discussions).

## License

[Apache License 2.0](LICENSE). © 2026 MOSS.
