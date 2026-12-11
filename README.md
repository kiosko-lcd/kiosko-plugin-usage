# kiosko-plugin-usage

What your AI costs: DeepSeek and Kimi balances, OpenAI spend, Claude Code's usage counted on this machine as ccusage counts it, and every coding agent (Codex, Kimi CLI, Qwen Code…) from ccusage.

A plugin for [Kiosko](https://github.com/kiosko-lcd/kiosko), the widget mosaic for small USB LCD panels.

![Usage](docs/rail.png)

## Install

In Kiosko, **Plugins → Install from npm** → `kiosko-plugin-usage`, then restart Kiosko. Or from a terminal:

```sh
npm install --prefix ~/.config/kiosko/plugins kiosko-plugin-usage
```

(macOS: `~/Library/Application Support/Kiosko/plugins`, Windows: `%APPDATA%\Kiosko\plugins`.)

## Requirements

- For `usage/ccusage`: nothing; it reads Claude Code's transcripts (`~/.claude/projects`, or `$CLAUDE_CONFIG_DIR`). [`ccusage`](https://github.com/ccusage/ccusage) only if you choose *Run ccusage* or *Check against ccusage daily*.
- For `usage/agents`: [`ccusage`](https://github.com/ccusage/ccusage) 20 or newer on the `PATH` (`npm install -g ccusage`).
- For `usage/accounts`: an API key of each provider you want to see (see *Providers* below). Nothing is asked of a provider without a key.

## What it does on your machine

- **Internet**: contacts `api.deepseek.com`, `api.moonshot.cn`, `api.moonshot.ai`, `api.openai.com`.
- **Reads**: Claude Code's transcripts (token counts, models, ids and times only), in `~/.claude/projects`, `~/.config/claude/projects` or the folders you choose.
- **Environment**: `CLAUDE_CONFIG_DIR`, `XDG_CONFIG_HOME`.
- **Runs**: `ccusage`, for `usage/agents` (and for `usage/ccusage` only if you ask).

## Widgets

### Usage — `usage/rail`

Limit windows (or spend against your caps) as bars with their reset time, and today’s tokens by model.

![Usage](docs/rail.png)

Uses: `usage/ccusage`.

| Option | Type | Default | |
|---|---|---|---|
| `bars` | number | `2` | Bars |
| `models` | number | `3` | Models listed. 0 = only today's total. |
| `warn` | number | `60` | Amber from. How full a bar is. |
| `alert` | number | `85` | Red from |

### Spend per 5-hour block — `usage/blocks`

The equivalent cost of the last 5-hour blocks (twelve by default), the running one highlighted: is today unusual?

![Spend per 5-hour block](docs/blocks.png)

Uses: `usage/ccusage`.

| Option | Type | Default | |
|---|---|---|---|
| `blocks` | number | `12` | Blocks shown. 12 = two and a half days; 48 = ten. |

### AI balance — `usage/balance`

What is left on each AI account (DeepSeek, Kimi) in its own currency, amber when it runs low; OpenAI’s spend this month against your budget.

![AI balance](docs/balance.png)

Uses: `usage/accounts`.

| Option | Type | Default | |
|---|---|---|---|
| `models` | number | `2` | Models listed. Today’s tokens by model, where the provider gives them (OpenAI). |

### AI accounts at a glance — `usage/summary`

One line per AI account: its balance or this month’s spend, and a word when it runs low or can’t be read. For narrow strips.

![AI accounts at a glance](docs/summary.png)

Uses: `usage/accounts`.

*No options.*

### Coding agents — `usage/agents`

Each coding agent on this machine (Claude Code, Codex, Kimi CLI, Qwen Code…): tokens and equivalent cost today, cost this month, and today’s models.

![Coding agents](docs/agents.png)

Uses: `usage/agents`.

| Option | Type | Default | |
|---|---|---|---|
| `models` | number | `3` | Models listed. Under the table, if there is room. |
| `month` | boolean | `true` | Show this month |

## Data sources

### Claude Code usage — `usage/ccusage`

Reads Claude Code’s transcripts itself, only what was added since the last look (every 30 s by default), and counts as ccusage does: the first look reads the last weeks once, after that it costs a few milliseconds. Only token counts, models, ids and times are read, never the conversation. It can also run ccusage instead, at most once a minute. Read every 30 s while a widget uses it. See *How `usage/ccusage` counts* below. Options are set once in Kiosko → Settings → Data sources.

| Option | Type | Default | |
|---|---|---|---|
| `engine` | `incremental` \| `ccusage` | `"incremental"` | How to count |
| `claudeDirs` | list | `[]` | Claude Code folders. Its config folders, if you use more than one (~/.claude, ~/.claude-work…). Empty: as ccusage, $CLAUDE_CONFIG_DIR, else ~/.config/claude and ~/.claude. |
| `verify` | boolean | `false` | Check against ccusage daily. Once a day, runs ccusage for the last week and writes in the log any day that differs. Needs ccusage. |
| `bin` | string | `"ccusage"` | ccusage command. Looked up in PATH unless it is a full path. May carry arguments, e.g. "npx ccusage". |
| `mode` | `max` \| `api` | `"max"` | Plan |
| `dailyCap` | number | `25` | Daily cap (API) |
| `monthlyCap` | number | `400` | Monthly cap (API) |
| `calibration.metric` | `cost` \| `tokens` | `"cost"` | Measure |
| `calibration.lookbackDays` | number | `30` | Days of history (0 = all) |
| `calibration.percentile` | number | `100` | Percentile that marks 100 % |

### AI accounts (balance and spend) — `usage/accounts`

Asks each provider with a key for its balance or spend, every 5 minutes by default and never more often than every 2. A provider that fails waits longer before the next try (5 min, then 10, 20… up to an hour). Read every 5 min while a widget uses it. Options are set once in Kiosko → Settings → Data sources.

| Option | Type | Default | |
|---|---|---|---|
| `deepseek.apiKey` | string | *(secret)* | API key. From platform.deepseek.com → API keys. Mainland China and international use the same platform. |
| `deepseek.lowBalance` | number | `10` | Warn below. In the account’s own currency. 0 = never. |
| `kimi.apiKey` | string | *(secret)* | API key. From platform.kimi.com (mainland China) or platform.kimi.ai (international) → API keys. A key only works on its own platform. |
| `kimi.region` | `cn` \| `global` | `"cn"` | Platform |
| `kimi.lowBalance` | number | `10` | Warn below. In the account’s own currency. 0 = never. |
| `openai.adminKey` | string | *(secret)* | Admin key. An organization Admin key (platform.openai.com → Settings → Organization → Admin keys), not a project key. |
| `openai.monthlyBudget` | number | `0` | Monthly budget. Amber from 80 %, red from 100 %. 0 = no bar. |

### Coding agents usage (ccusage) — `usage/agents`

Runs ccusage 20 or newer once every 2 minutes by default (never more often than every minute): today and this month for each coding agent it finds on this machine (Claude Code, Codex, Kimi CLI, Qwen Code, Gemini CLI, OpenCode…). Costs are ccusage’s estimates in USD. Read every 2 min while a widget uses it. Options are set once in Kiosko → Settings → Data sources.

| Option | Type | Default | |
|---|---|---|---|
| `bin` | string | `"ccusage"` | ccusage command. Looked up in PATH unless it is a full path. May carry arguments, e.g. "npx ccusage@latest". |
| `offline` | boolean | `false` | Offline prices. Use the prices ccusage has cached instead of downloading them: for networks where GitHub is slow or blocked. |

## Providers

Three sources, each optional: place only the widgets you want, and fill in only the keys you have.

| Source | What it reads | Where | Mainland China |
|---|---|---|---|
| `usage/ccusage` | Claude Code from its local transcripts, read little by little and counted as ccusage does (or by running ccusage): limit windows or spend against caps, tokens by model, 5-hour blocks | this machine | — (Claude is not offered there) |
| `usage/agents` | every coding agent ccusage finds on this machine: Claude Code, Codex, **Kimi CLI**, **Qwen Code**, Gemini CLI, OpenCode, Copilot CLI… | this machine | yes (Kimi CLI, Qwen Code; turn on *Offline prices* if GitHub is slow or blocked) |
| `usage/accounts` | balances and spend from each provider's billing API, with your key | the provider | yes (DeepSeek, Kimi on platform.kimi.com) |

### Keys for `usage/accounts`

Kiosko → Settings → Data sources → *AI accounts*. Keys are stored as secrets: masked in the editor and never written to a log. Balances are read every 5 minutes by default (2 at the most); a provider that fails waits longer before the next try (5, 10, 20, 40 minutes, then hourly; an hour after a refused key) and keeps showing its last figure, dimmed, with the reason. Amounts are shown in the currency the provider gives (¥ for CNY in simplified Chinese, CN¥ elsewhere, US$ in Taiwan); nothing is converted.

- **DeepSeek** — [platform.deepseek.com](https://platform.deepseek.com) → *API keys*. One platform for mainland China and abroad; the balance is in CNY or USD, as topped up. API: [`GET /user/balance`](https://api-docs.deepseek.com/api/get-user-balance).
- **Kimi (Moonshot AI)** — mainland China: [platform.kimi.com](https://platform.kimi.com) (balance in CNY); international: [platform.kimi.ai](https://platform.kimi.ai) (USD). Pick the matching *Platform*: a key only works on its own. API: [`GET /v1/users/me/balance`](https://platform.kimi.com/docs/api/balance).
- **OpenAI** — an organization **Admin key** ([platform.openai.com](https://platform.openai.com) → Settings → Organization → Admin keys; a project key is refused). Shows this month's spend (UTC days) against an optional budget, and today's tokens by model. There is no API for the prepaid credit balance. APIs: [costs](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs), [completions usage](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/completions).

### How `usage/ccusage` counts

With the default *How to count* (`incremental`), the plugin reads Claude Code's transcripts itself and never runs ccusage:

- **Same numbers as ccusage.** Which lines count, the de-duplication of streamed and replayed messages, the 5-hour blocks, local days and the prices follow ccusage 20.0.48 (MIT; see `NOTICE`). Prices come from a table shipped with the plugin (`src/claude-prices.json`, generated by running ccusage on probe transcripts, `npm run prices`): nothing is downloaded while reading.
- **Little by little.** Every 30 s it looks at the files' size and date and reads only the lines added since last time (a few milliseconds). The first look reads the files touched in the window it needs (this month, this week and *Days of history*): some seconds of one core, once. A line still being written waits for the next look.
- **What it keeps.** In the plugin's data folder (about 1 MB for a busy month): how far it read in each file, totals per day, model and 5-hour block, and short hashes of message ids to avoid counting a message twice. Nothing of the conversation is read or kept: only times, models, token counts, ids and costs.
- **What it doesn't undo.** A deleted transcript keeps its tokens in the totals; a file that shrinks or is replaced is read again from the start, without counting twice.
- **One known difference with ccusage itself:** ccusage's `daily` drops a side-question (`/btw`) replay of an earlier message, while its `weekly` and `blocks` count it again when the replay carries another request id and time. This plugin counts like `daily` everywhere, so its weeks and blocks can be lower than ccusage's `weekly`/`blocks` and equal to the sum of its days.
- *Check against ccusage daily* (`verify`, off by default) runs ccusage once a day and writes in Kiosko's log any past day that differs by more than 0.5 %.
- Several Claude Code config folders (`CLAUDE_CONFIG_DIR=a,b`, or `~/.claude` and `~/.claude-work`): list them in *Claude Code folders*. Kiosko started as a service may not see your shell's `CLAUDE_CONFIG_DIR`.

### Not included, and why

- **Qwen (Alibaba Cloud Model Studio / DashScope)**: no API returns the balance or the bill with a Model Studio API key; they are only in the console ([billing](https://help.aliyun.com/en/model-studio/bill-query-and-cost-management)). Qwen Code's own usage is in `usage/agents`.
- **Zhipu GLM (bigmodel.cn)**: its [API reference](https://docs.bigmodel.cn/llms.txt) has no balance or usage endpoint.
- **SiliconFlow**: its only balance endpoint, `/v1/user/info`, was [switched off on 2026-08-14](https://docs.siliconflow.cn/en/release-notes/overview) with no replacement yet.
- **Gemini API**: usage and billing are only in AI Studio and Cloud Billing ([billing](https://aistudio.google.com/docs/billing)); no key-based API. Gemini CLI's usage is in `usage/agents`.

## Development

```sh
npm install
npm test          # node:test
npm run check     # TypeScript
npm run build     # dist/index.js, what Kiosko loads
```

To try it in a running Kiosko without publishing: `kiosko plugins link .` and restart Kiosko.

Working on Kiosko and its plugins together: clone them side by side
(`kiosko/` and `kiosko-plugins/kiosko-plugin-usage/`) and run `npm install` in
`kiosko/`; its workspaces link every plugin found in `../kiosko-plugins`.

## License

MIT
