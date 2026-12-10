/**
 * AI usage from several places, each a source of its own:
 *
 * - `usage/ccusage`: Claude Code, from its local transcripts: the limit
 *   windows of a subscription (or spend against caps on the API), today's
 *   tokens by model and the spend of the last 5-hour blocks. Counted here
 *   incrementally as ccusage counts (`incremental.ts`), or by running
 *   ccusage (`engine: 'ccusage'`). Same snapshot either way.
 * - `usage/accounts`: balances and spend from the providers' billing APIs
 *   with an API key: DeepSeek and Moonshot (Kimi), which serve mainland
 *   China, and OpenAI.
 * - `usage/agents`: every coding agent ccusage reads (Claude Code, Codex,
 *   Kimi CLI, Qwen Code, Gemini CLI…), one row each.
 */
import { definePlugin, defineSource, defineWidget, t, type Localized } from '@kiosko/sdk';
import { SPARK_BLOCKS, execRunner, type UsageSnapshot } from './ccusage.ts';
import { readClaudeUsage } from './claude-source.ts';
import { USAGE_SOURCE, drawBlocks, drawRail, level, railRatios, usageOf } from './draw.ts';
import { accountsDemo, agentsDemo, usageMax } from './demo.ts';
import { PROVIDERS, balanceLevel, createAccounts, type AccountsData } from './accounts.ts';
import { readAgents, type AgentsSnapshot } from './agents.ts';
import { ACCOUNTS_SOURCE, AGENTS_SOURCE, accountsOf, agentsOf, drawAgents, drawBalance, drawSummary, headline } from './draw-accounts.ts';

export type { UsageSnapshot, UsageWindow, UsageSpend, BlockPoint } from './ccusage.ts';
export type { Account, AccountsData, Money } from './account.ts';
export type { AgentsSnapshot, AgentUsage } from './agents.ts';

export const ccusageSource = defineSource({
  id: 'ccusage',
  name: { en: 'Claude Code usage', es: 'Consumo de Claude Code', de: 'Claude-Code-Nutzung', 'zh-Hant': 'Claude Code 用量', 'zh-Hans': 'Claude Code 用量' },
  description: {
    en: 'Reads Claude Code’s transcripts itself, only what was added since the last look (every 30 s by default), and counts as ccusage does: the first look reads the last weeks once, after that it costs a few milliseconds. Only token counts, models, ids and times are read, never the conversation. It can also run ccusage instead, at most once a minute.',
    es: 'Lee las transcripciones de Claude Code por su cuenta, solo lo añadido desde la última vez (cada 30 s por defecto), y cuenta como ccusage: la primera vez lee las últimas semanas, después cuesta unos milisegundos. Solo lee tokens, modelos, identificadores y horas, nunca la conversación. También puede ejecutar ccusage en su lugar, como mucho una vez por minuto.',
    de: 'Liest die Transkripte von Claude Code selbst, nur was seit dem letzten Blick hinzugekommen ist (standardmäßig alle 30 s), und zählt wie ccusage: Der erste Blick liest einmal die letzten Wochen, danach kostet es ein paar Millisekunden. Gelesen werden nur Token-Zahlen, Modelle, IDs und Zeiten, nie das Gespräch. Kann stattdessen auch ccusage ausführen, höchstens einmal pro Minute.',
    'zh-Hant': '自行讀取 Claude Code 的對話紀錄，只讀上次之後新增的部分（預設每 30 秒），計算方式與 ccusage 相同：第一次會讀過去幾週的紀錄，之後每次只需幾毫秒。只讀取 token 數、模型、ID 與時間，從不讀取對話內容。也可改為執行 ccusage，最多每分鐘一次。',
    'zh-Hans': '自行读取 Claude Code 的对话记录，只读上次之后新增的部分（默认每 30 秒），计算方式与 ccusage 相同：第一次会读过去几周的记录，之后每次只需几毫秒。只读取 token 数、模型、ID 和时间，从不读取对话内容。也可改为运行 ccusage，最多每分钟一次。',
  },
  options: t.object({
    engine: t.enum(['incremental', 'ccusage'] as const, {
      default: 'incremental',
      label: { en: 'How to count', es: 'Cómo contar', de: 'Wie zählen', 'zh-Hant': '計算方式', 'zh-Hans': '计算方式' },
      labels: {
        incremental: { en: 'Read the transcripts here, little by little', es: 'Leer aquí las transcripciones, poco a poco', de: 'Transkripte hier lesen, Stück für Stück', 'zh-Hant': '在此逐步讀取對話紀錄', 'zh-Hans': '在此逐步读取对话记录' },
        ccusage: { en: 'Run ccusage (whole history, every minute)', es: 'Ejecutar ccusage (todo el historial, cada minuto)', de: 'ccusage ausführen (ganzer Verlauf, jede Minute)', 'zh-Hant': '執行 ccusage（完整歷史，每分鐘）', 'zh-Hans': '运行 ccusage（完整历史，每分钟）' },
      },
    }),
    claudeDirs: t.list(t.string({ format: 'path', risk: 'path' }), {
      advanced: true,
      label: { en: 'Claude Code folders', es: 'Carpetas de Claude Code', de: 'Claude-Code-Ordner', 'zh-Hant': 'Claude Code 資料夾', 'zh-Hans': 'Claude Code 文件夹' },
      help: {
        en: 'Its config folders, if you use more than one (~/.claude, ~/.claude-work…). Empty: as ccusage, $CLAUDE_CONFIG_DIR, else ~/.config/claude and ~/.claude.',
        es: 'Sus carpetas de configuración, si usas más de una (~/.claude, ~/.claude-trabajo…). Vacío: como ccusage, $CLAUDE_CONFIG_DIR y si no ~/.config/claude y ~/.claude.',
        de: 'Seine Konfigurationsordner, falls du mehrere nutzt (~/.claude, ~/.claude-arbeit …). Leer: wie ccusage, $CLAUDE_CONFIG_DIR, sonst ~/.config/claude und ~/.claude.',
        'zh-Hant': '它的設定資料夾（若你使用不只一個，例如 ~/.claude、~/.claude-work……）。留空：與 ccusage 相同，先用 $CLAUDE_CONFIG_DIR，否則用 ~/.config/claude 與 ~/.claude。',
        'zh-Hans': '它的配置文件夹（如果你使用不止一个，例如 ~/.claude、~/.claude-work……）。留空：与 ccusage 相同，先用 $CLAUDE_CONFIG_DIR，否则用 ~/.config/claude 和 ~/.claude。',
      },
    }),
    verify: t.boolean({
      default: false,
      advanced: true,
      label: { en: 'Check against ccusage daily', es: 'Comprobar con ccusage cada día', de: 'Täglich mit ccusage abgleichen', 'zh-Hant': '每天與 ccusage 核對', 'zh-Hans': '每天与 ccusage 核对' },
      help: {
        en: 'Once a day, runs ccusage for the last week and writes in the log any day that differs. Needs ccusage.',
        es: 'Una vez al día ejecuta ccusage sobre la última semana y anota en el registro cualquier día que no cuadre. Necesita ccusage.',
        de: 'Führt einmal am Tag ccusage für die letzte Woche aus und schreibt jeden abweichenden Tag ins Protokoll. Braucht ccusage.',
        'zh-Hant': '每天執行一次 ccusage 核對過去一週，若有不一致的日子會寫入記錄。需要 ccusage。',
        'zh-Hans': '每天运行一次 ccusage 核对过去一周，如有不一致的日子会写入日志。需要 ccusage。',
      },
    }),
    bin: t.string({
      default: 'ccusage',
      risk: 'exec',
      advanced: true,
      label: { en: 'ccusage command', es: 'Comando de ccusage', de: 'ccusage-Befehl', 'zh-Hant': 'ccusage 指令', 'zh-Hans': 'ccusage 命令' },
      help: { en: 'Looked up in PATH unless it is a full path. May carry arguments, e.g. "npx ccusage".', es: 'Se busca en el PATH salvo que sea una ruta completa. Puede llevar argumentos, p. ej. "npx ccusage".', de: 'Wird im PATH gesucht, sofern es kein vollständiger Pfad ist. Darf Argumente enthalten, z. B. „npx ccusage“.', 'zh-Hant': '除非是完整路徑，否則會在 PATH 中尋找。可帶參數，例如「npx ccusage」。', 'zh-Hans': '除非是完整路径，否则在 PATH 中查找。可带参数，例如“npx ccusage”。' },
    }),
    mode: t.enum(['max', 'api'] as const, {
      label: { en: 'Plan', es: 'Plan', de: 'Tarif', 'zh-Hant': '方案', 'zh-Hans': '套餐' },
      labels: { max: { en: 'Subscription: limit windows', es: 'Suscripción: ventanas de límite', de: 'Abo: Limit-Fenster', 'zh-Hant': '訂閱：限制時段', 'zh-Hans': '订阅：限额窗口' }, api: { en: 'API: spend against caps', es: 'API: gasto contra topes', de: 'API: Ausgaben gegen Obergrenzen', 'zh-Hant': 'API：花費對照上限', 'zh-Hans': 'API：花费对照上限' } },
    }),
    dailyCap: t.number({ default: 25, min: 0, step: 1, unit: 'USD', label: { en: 'Daily cap (API)', es: 'Tope diario (API)', de: 'Tageslimit (API)', 'zh-Hant': '每日上限（API）', 'zh-Hans': '每日上限（API）' } }),
    monthlyCap: t.number({ default: 400, min: 0, step: 10, unit: 'USD', label: { en: 'Monthly cap (API)', es: 'Tope mensual (API)', de: 'Monatslimit (API)', 'zh-Hant': '每月上限（API）', 'zh-Hans': '每月上限（API）' } }),
    calibration: t.object(
      {
        metric: t.enum(['cost', 'tokens'] as const, { label: { en: 'Measure', es: 'Medida', de: 'Maß', 'zh-Hant': '計量方式', 'zh-Hans': '计量方式' }, labels: { cost: { en: 'Equivalent cost', es: 'Coste equivalente', de: 'Gegenwert in Kosten', 'zh-Hant': '等值成本', 'zh-Hans': '等效成本' }, tokens: { en: 'Tokens', es: 'Tokens', de: 'Tokens', 'zh-Hant': 'Token 數', 'zh-Hans': 'Token 数' } } }),
        lookbackDays: t.integer({ default: 30, min: 0, max: 365, label: { en: 'Days of history (0 = all)', es: 'Días de histórico (0 = todo)', de: 'Tage Verlauf (0 = alle)', 'zh-Hant': '歷史天數（0 = 全部）', 'zh-Hans': '历史天数（0 = 全部）' } }),
        percentile: t.integer({ default: 100, min: 1, max: 100, slider: true, unit: '%', label: { en: 'Percentile that marks 100 %', es: 'Percentil que marca el 100 %', de: 'Perzentil, das 100 % markiert', 'zh-Hant': '標示 100 % 的百分位數', 'zh-Hans': '标记 100 % 的百分位数' } }),
      },
      {
        advanced: true,
        label: { en: 'Calibration (subscription)', es: 'Calibración (suscripción)', de: 'Kalibrierung (Abo)', 'zh-Hant': '校準（訂閱）', 'zh-Hans': '校准（订阅）' },
        help: {
          en: 'The transcripts don’t say your plan’s limit, so a full bar is your own busiest block or week.',
          es: 'Las transcripciones no dicen el límite del plan, así que la barra llena es tu bloque o semana más cargados.',
          de: 'Die Transkripte nennen das Limit deines Tarifs nicht, daher ist ein voller Balken dein eigener intensivster Block bzw. deine intensivste Woche.',
          'zh-Hant': '對話紀錄不會顯示你方案的限額，因此滿格代表你自己用量最高的區塊或週。',
          'zh-Hans': '对话记录不会显示你套餐的限额，因此满条代表你自己用量最高的区块或周。',
        },
      },
    ),
  }),
  // A pass stats the transcripts and reads what was added: milliseconds. With `engine: ccusage` it runs ccusage at most once a minute whatever this says.
  intervalMs: 30_000,
  minIntervalMs: 15_000,
  // The first read goes through the last weeks of history (a few seconds; it carries on past a timeout and the next read picks it up).
  timeoutMs: 120_000,
  read: (ctx): Promise<UsageSnapshot> => readClaudeUsage(ctx.options, ctx, Date.now()),
  demo: ({ now }) => usageMax(now),
});

const lowBalance = (def: number) =>
  t.number({
    default: def,
    min: 0,
    step: 1,
    label: { en: 'Warn below', es: 'Avisar por debajo de', de: 'Warnen unter', 'zh-Hant': '低於此額度時提醒', 'zh-Hans': '低于此额度时提醒' },
    help: { en: 'In the account’s own currency. 0 = never.', es: 'En la moneda de la cuenta. 0 = nunca.', de: 'In der Währung des Kontos. 0 = nie.', 'zh-Hant': '以帳戶本身的幣別計。0 = 不提醒。', 'zh-Hans': '以账户本身的币种计。0 = 不提醒。' },
  });
const apiKey = (help: Localized) => t.string({ secret: true, label: { en: 'API key', es: 'Clave de API', de: 'API-Schlüssel', 'zh-Hant': 'API 金鑰', 'zh-Hans': 'API 密钥' }, help });

let accountsReader: ReturnType<typeof createAccounts> | undefined;

export const accountsSource = defineSource({
  id: 'accounts',
  name: { en: 'AI accounts (balance and spend)', es: 'Cuentas de IA (saldo y gasto)', de: 'KI-Konten (Guthaben und Ausgaben)', 'zh-Hant': 'AI 帳戶（餘額與花費）', 'zh-Hans': 'AI 账户（余额与消费）' },
  description: {
    en: 'Asks each provider with a key for its balance or spend, every 5 minutes by default and never more often than every 2. A provider that fails waits longer before the next try (5 min, then 10, 20… up to an hour).',
    es: 'Pregunta a cada proveedor con clave por su saldo o su gasto, cada 5 minutos por defecto y nunca más de una vez cada 2. Un proveedor que falla espera más antes del siguiente intento (5 min, luego 10, 20… hasta una hora).',
    de: 'Fragt jeden Anbieter mit Schlüssel nach Guthaben oder Ausgaben, standardmäßig alle 5 Minuten und nie öfter als alle 2. Ein Anbieter, der ausfällt, wartet länger bis zum nächsten Versuch (5 min, dann 10, 20 … bis zu einer Stunde).',
    'zh-Hant': '向每個已填金鑰的服務商查詢餘額或花費，預設每 5 分鐘一次，最快每 2 分鐘一次。查詢失敗的服務商會等更久再試（5 分鐘，接著 10、20……最長一小時）。',
    'zh-Hans': '向每个已填密钥的服务商查询余额或消费，默认每 5 分钟一次，最快每 2 分钟一次。查询失败的服务商会等更久再试（5 分钟，然后 10、20……最长一小时）。',
  },
  options: t.object({
    deepseek: t.object(
      {
        apiKey: apiKey({
          en: 'From platform.deepseek.com → API keys. Mainland China and international use the same platform.',
          es: 'En platform.deepseek.com → API keys. China continental y el resto usan la misma plataforma.',
          de: 'Unter platform.deepseek.com → API keys. Festlandchina und international nutzen dieselbe Plattform.',
          'zh-Hant': '於 platform.deepseek.com → API keys 建立。中國大陸與國際使用同一平台。',
          'zh-Hans': '在 platform.deepseek.com → API keys 创建。中国大陆与海外使用同一平台。',
        }),
        lowBalance: lowBalance(10),
      },
      { label: { en: 'DeepSeek', es: 'DeepSeek', de: 'DeepSeek', 'zh-Hant': 'DeepSeek', 'zh-Hans': 'DeepSeek' } },
    ),
    kimi: t.object(
      {
        apiKey: apiKey({
          en: 'From platform.kimi.com (mainland China) or platform.kimi.ai (international) → API keys. A key only works on its own platform.',
          es: 'En platform.kimi.com (China continental) o platform.kimi.ai (internacional) → API keys. Cada clave sirve solo en su plataforma.',
          de: 'Unter platform.kimi.com (Festlandchina) oder platform.kimi.ai (international) → API keys. Ein Schlüssel gilt nur auf seiner Plattform.',
          'zh-Hant': '於 platform.kimi.com（中國大陸）或 platform.kimi.ai（國際）→ API 金鑰 建立。金鑰只能用於所屬平台。',
          'zh-Hans': '在 platform.kimi.com（中国大陆）或 platform.kimi.ai（国际）→ API Key 管理 创建。密钥只能用于所属平台。',
        }),
        region: t.enum(['cn', 'global'] as const, {
          label: { en: 'Platform', es: 'Plataforma', de: 'Plattform', 'zh-Hant': '平台', 'zh-Hans': '平台' },
          labels: {
            cn: { en: 'Mainland China (platform.kimi.com, CNY)', es: 'China continental (platform.kimi.com, CNY)', de: 'Festlandchina (platform.kimi.com, CNY)', 'zh-Hant': '中國大陸（platform.kimi.com，人民幣）', 'zh-Hans': '中国大陆（platform.kimi.com，人民币）' },
            global: { en: 'International (platform.kimi.ai, USD)', es: 'Internacional (platform.kimi.ai, USD)', de: 'International (platform.kimi.ai, USD)', 'zh-Hant': '國際（platform.kimi.ai，美元）', 'zh-Hans': '国际（platform.kimi.ai，美元）' },
          },
        }),
        lowBalance: lowBalance(10),
      },
      { label: { en: 'Kimi (Moonshot AI)', es: 'Kimi (Moonshot AI)', de: 'Kimi (Moonshot AI)', 'zh-Hant': 'Kimi（月之暗面）', 'zh-Hans': 'Kimi（月之暗面）' } },
    ),
    openai: t.object(
      {
        adminKey: t.string({
          secret: true,
          label: { en: 'Admin key', es: 'Clave de administración', de: 'Admin-Schlüssel', 'zh-Hant': '管理員金鑰', 'zh-Hans': '管理员密钥' },
          help: {
            en: 'An organization Admin key (platform.openai.com → Settings → Organization → Admin keys), not a project key.',
            es: 'Una clave de administración de la organización (platform.openai.com → Settings → Organization → Admin keys), no una de proyecto.',
            de: 'Ein Admin-Schlüssel der Organisation (platform.openai.com → Settings → Organization → Admin keys), kein Projektschlüssel.',
            'zh-Hant': '組織的管理員金鑰（platform.openai.com → Settings → Organization → Admin keys），不是專案金鑰。',
            'zh-Hans': '组织的管理员密钥（platform.openai.com → Settings → Organization → Admin keys），不是项目密钥。',
          },
        }),
        monthlyBudget: t.number({
          default: 0,
          min: 0,
          step: 10,
          unit: 'USD',
          label: { en: 'Monthly budget', es: 'Presupuesto mensual', de: 'Monatsbudget', 'zh-Hant': '每月預算', 'zh-Hans': '每月预算' },
          help: { en: 'Amber from 80 %, red from 100 %. 0 = no bar.', es: 'Ámbar desde el 80 %, rojo desde el 100 %. 0 = sin barra.', de: 'Gelb ab 80 %, rot ab 100 %. 0 = kein Balken.', 'zh-Hant': '達 80 % 轉為琥珀色，達 100 % 轉為紅色。0 = 不顯示長條。', 'zh-Hans': '达 80 % 变为琥珀色，达 100 % 变为红色。0 = 不显示条形。' },
        }),
      },
      { label: { en: 'OpenAI', es: 'OpenAI', de: 'OpenAI', 'zh-Hant': 'OpenAI', 'zh-Hans': 'OpenAI' } },
    ),
  }),
  intervalMs: 5 * 60_000,
  // Balances don't move by the second, and these are someone's billing APIs.
  minIntervalMs: 2 * 60_000,
  // Each request gives up on its own after 15 s.
  timeoutMs: 60_000,
  // One reader for the plugin's life, so the backoff and the last good figures survive between reads.
  read: (ctx): Promise<AccountsData> => (accountsReader ??= createAccounts({ log: (m) => ctx.log(m) })).read(ctx.options, ctx.signal, Date.now()),
  demo: ({ now, locale }) => accountsDemo(now, locale),
});

export const agentsSource = defineSource({
  id: 'agents',
  name: { en: 'Coding agents usage (ccusage)', es: 'Consumo de agentes de programación (ccusage)', de: 'Nutzung von Coding-Agenten (ccusage)', 'zh-Hant': '程式設計代理用量（ccusage）', 'zh-Hans': '编程智能体用量（ccusage）' },
  description: {
    en: 'Runs ccusage 20 or newer once every 2 minutes by default (never more often than every minute): today and this month for each coding agent it finds on this machine (Claude Code, Codex, Kimi CLI, Qwen Code, Gemini CLI, OpenCode…). Costs are ccusage’s estimates in USD.',
    es: 'Ejecuta ccusage 20 o posterior cada 2 minutos por defecto (nunca más de una vez por minuto): hoy y este mes de cada agente de programación que encuentre en esta máquina (Claude Code, Codex, Kimi CLI, Qwen Code, Gemini CLI, OpenCode…). Los costes son estimaciones de ccusage en USD.',
    de: 'Führt ccusage 20 oder neuer standardmäßig alle 2 Minuten aus (nie öfter als jede Minute): heute und diesen Monat für jeden Coding-Agenten auf diesem Rechner (Claude Code, Codex, Kimi CLI, Qwen Code, Gemini CLI, OpenCode …). Kosten sind Schätzungen von ccusage in USD.',
    'zh-Hant': '預設每 2 分鐘執行一次 ccusage 20 以上版本（最快每分鐘一次）：列出本機每個程式設計代理（Claude Code、Codex、Kimi CLI、Qwen Code、Gemini CLI、OpenCode……）今日與本月的用量。成本為 ccusage 以美元估算的值。',
    'zh-Hans': '默认每 2 分钟运行一次 ccusage 20 及以上版本（最快每分钟一次）：列出本机每个编程智能体（Claude Code、Codex、Kimi CLI、Qwen Code、Gemini CLI、OpenCode……）今日与本月的用量。成本为 ccusage 以美元估算的值。',
  },
  options: t.object({
    bin: t.string({
      default: 'ccusage',
      risk: 'exec',
      label: { en: 'ccusage command', es: 'Comando de ccusage', de: 'ccusage-Befehl', 'zh-Hant': 'ccusage 指令', 'zh-Hans': 'ccusage 命令' },
      help: { en: 'Looked up in PATH unless it is a full path. May carry arguments, e.g. "npx ccusage@latest".', es: 'Se busca en el PATH salvo que sea una ruta completa. Puede llevar argumentos, p. ej. "npx ccusage@latest".', de: 'Wird im PATH gesucht, sofern es kein vollständiger Pfad ist. Darf Argumente enthalten, z. B. „npx ccusage@latest“.', 'zh-Hant': '除非是完整路徑，否則會在 PATH 中尋找。可帶參數，例如 "npx ccusage@latest"。', 'zh-Hans': '除非是完整路径，否则在 PATH 中查找。可带参数，例如 "npx ccusage@latest"。' },
    }),
    offline: t.boolean({
      default: false,
      label: { en: 'Offline prices', es: 'Precios sin conexión', de: 'Preise offline', 'zh-Hant': '離線價格', 'zh-Hans': '离线价格' },
      help: {
        en: 'Use the prices ccusage has cached instead of downloading them: for networks where GitHub is slow or blocked.',
        es: 'Usa los precios que ccusage tiene guardados en vez de descargarlos: para redes donde GitHub va lento o está bloqueado.',
        de: 'Nutzt die von ccusage zwischengespeicherten Preise, statt sie herunterzuladen: für Netze, in denen GitHub langsam oder gesperrt ist.',
        'zh-Hant': '使用 ccusage 已快取的價格，不再下載：適合 GitHub 緩慢或無法連線的網路。',
        'zh-Hans': '使用 ccusage 已缓存的价格，不再下载：适合 GitHub 缓慢或无法访问的网络。',
      },
    }),
  }),
  intervalMs: 2 * 60_000,
  // One ccusage run walks every agent's history: a few seconds of CPU.
  minIntervalMs: 60_000,
  timeoutMs: 120_000,
  read: (ctx): Promise<AgentsSnapshot> => readAgents(ctx.options, execRunner(ctx.options.bin, ctx.signal), Date.now()),
  demo: ({ now, locale }) => agentsDemo(now, locale),
});

const thresholds = {
  warn: t.integer({ default: 60, min: 0, max: 100, unit: '%', slider: true, label: { en: 'Amber from', es: 'Ámbar desde', de: 'Gelb ab', 'zh-Hant': '琥珀色門檻', 'zh-Hans': '琥珀色阈值' }, help: { en: 'How full a bar is.', es: 'Lo llena que está una barra.', de: 'Wie voll ein Balken ist.', 'zh-Hant': '長條的填滿程度。', 'zh-Hans': '进度条的填充程度。' } }),
  alert: t.integer({ default: 85, min: 0, max: 100, unit: '%', slider: true, label: { en: 'Red from', es: 'Rojo desde', de: 'Rot ab', 'zh-Hant': '紅色門檻', 'zh-Hans': '红色阈值' } }),
};

// Nothing to show (the tile passes the turn): the source delivered, but
// only what the widget paints as "no data". Undefined is loading, not empty.
const usageEmpty = (sources: Record<string, unknown>, bars: boolean): boolean => {
  if (sources[USAGE_SOURCE] === undefined) return false;
  const u = usageOf(sources);
  if (!u) return true;
  return bars ? !!u.stale && !railRatios(u).length && !u.tokensToday : !u.blockHistory?.length;
};
// No account with a key, or every one failing with no figure to show.
const accountsEmpty = (sources: Record<string, unknown>): boolean =>
  sources[ACCOUNTS_SOURCE] !== undefined && (accountsOf(sources)?.accounts ?? []).every((a) => !!a.error && !headline(a));
const agentsEmpty = (sources: Record<string, unknown>): boolean => sources[AGENTS_SOURCE] !== undefined && !agentsOf(sources)?.agents.length;

export const railWidget = defineWidget({
  id: 'rail',
  name: { en: 'Usage', es: 'Consumo', de: 'Nutzung', 'zh-Hant': '用量', 'zh-Hans': '用量' },
  description: {
    en: 'Limit windows (or spend against your caps) as bars with their reset time, and today’s tokens by model.',
    es: 'Las ventanas de límite (o el gasto contra tus topes) en barras con su reinicio, y los tokens de hoy por modelo.',
    de: 'Limit-Fenster (oder Ausgaben gegen deine Obergrenzen) als Balken mit ihrer Reset-Zeit, und die heutigen Tokens nach Modell.',
    'zh-Hant': '以長條顯示各限制時段（或相對於上限的花費）及其重設時間，並列出今日各模型的 token。',
    'zh-Hans': '以进度条显示各限额窗口（或相对上限的花费）及其重置时间，并列出今日各模型的 token。',
  },
  icon: 'gauge',
  category: 'agents',
  tags: ['claude', 'ccusage', 'tokens', 'cost'],
  size: { min: { w: 220, h: 200 }, preferred: { w: 380, h: 390 } },
  options: t.object({
    bars: t.integer({ default: 2, min: 1, max: 2, label: { en: 'Bars', es: 'Barras', de: 'Balken', 'zh-Hant': '長條數', 'zh-Hans': '进度条数' } }),
    models: t.integer({ default: 3, min: 0, max: 8, label: { en: 'Models listed', es: 'Modelos listados', de: 'Aufgeführte Modelle', 'zh-Hant': '列出的模型數', 'zh-Hans': '列出的模型数' }, help: { en: '0 = only today\'s total.', es: '0 = solo el total de hoy.', de: '0 = nur die heutige Summe.', 'zh-Hant': '0 = 僅顯示今日總計。', 'zh-Hans': '0 = 仅显示今日总计。' } }),
    ...thresholds,
  }),
  sources: [USAGE_SOURCE],
  redraw: 'minute',
  render(g, ctx) {
    drawRail(g, ctx, ctx.options);
  },
  // Ambient information: only worth lighting the panel for when a bar is in the red.
  idle: ({ sources, options }) => {
    const u = usageOf(sources);
    return !u || !railRatios(u).some((r) => level(r, options) === 'alert');
  },
  empty: ({ sources }) => usageEmpty(sources, true),
  demo: ({ now }) => ({ sources: { [USAGE_SOURCE]: usageMax(now) } }),
});

export const blocksWidget = defineWidget({
  id: 'blocks',
  name: { en: 'Spend per 5-hour block', es: 'Gasto por bloque (5 h)', de: 'Ausgaben pro 5-Stunden-Block', 'zh-Hant': '每 5 小時區塊的花費', 'zh-Hans': '每 5 小时区块的花费' },
  description: {
    en: 'The equivalent cost of the last 5-hour blocks (twelve by default), the running one highlighted: is today unusual?',
    es: 'El coste equivalente de los últimos bloques de 5 horas (doce por defecto), con el actual destacado: ¿hoy es un día raro?',
    de: 'Der Kostengegenwert der letzten 5-Stunden-Blöcke (standardmäßig zwölf), der laufende hervorgehoben: Ist heute ungewöhnlich?',
    'zh-Hant': '最近幾個 5 小時區塊（預設十二個）的等值成本，目前的區塊會醒目標示：今天是否異常？',
    'zh-Hans': '最近几个 5 小时区块（默认十二个）的等效成本，当前区块高亮显示：今天是否异常？',
  },
  icon: 'bar-chart',
  category: 'agents',
  tags: ['claude', 'ccusage', 'cost', 'sparkline'],
  size: { min: { w: 200, h: 100 }, preferred: { w: 600, h: 200 } },
  sources: [USAGE_SOURCE],
  options: t.object({
    blocks: t.integer({ default: 12, min: 4, max: SPARK_BLOCKS, label: { en: 'Blocks shown', es: 'Bloques mostrados', de: 'Angezeigte Blöcke', 'zh-Hant': '顯示的區塊數', 'zh-Hans': '显示的区块数' }, help: { en: '12 = two and a half days; 48 = ten.', es: '12 = dos días y medio; 48 = diez.', de: '12 = zweieinhalb Tage; 48 = zehn.', 'zh-Hant': '12 = 兩天半；48 = 十天。', 'zh-Hans': '12 = 两天半；48 = 十天。' } }),
  }),
  render(g, ctx) {
    drawBlocks(g, ctx, ctx.options.blocks);
  },
  idle: () => true,
  empty: ({ sources }) => usageEmpty(sources, false),
  demo: ({ now }) => ({ sources: { [USAGE_SOURCE]: usageMax(now) } }),
});

const ACCOUNT_TAGS = ['deepseek', 'kimi', 'moonshot', 'openai', 'balance', 'cost'];

export const balanceWidget = defineWidget({
  id: 'balance',
  name: { en: 'AI balance', es: 'Saldo de IA', de: 'KI-Guthaben', 'zh-Hant': 'AI 餘額', 'zh-Hans': 'AI 余额' },
  description: {
    en: 'What is left on each AI account (DeepSeek, Kimi) in its own currency, amber when it runs low; OpenAI’s spend this month against your budget.',
    es: 'Lo que queda en cada cuenta de IA (DeepSeek, Kimi) en su moneda, en ámbar cuando queda poco; el gasto de OpenAI este mes contra tu presupuesto.',
    de: 'Was auf jedem KI-Konto (DeepSeek, Kimi) in seiner Währung übrig ist, gelb wenn es knapp wird; die Ausgaben bei OpenAI in diesem Monat gegen dein Budget.',
    'zh-Hant': '各 AI 帳戶（DeepSeek、Kimi）以原幣別顯示的剩餘餘額，偏低時轉為琥珀色；以及 OpenAI 本月花費對照預算。',
    'zh-Hans': '各 AI 账户（DeepSeek、Kimi）以原币种显示的剩余余额，偏低时变为琥珀色；以及 OpenAI 本月消费对照预算。',
  },
  icon: 'wallet',
  category: 'agents',
  tags: ACCOUNT_TAGS,
  size: { min: { w: 160, h: 80 }, preferred: { w: 600, h: 200 } },
  options: t.object({
    models: t.integer({ default: 2, min: 0, max: 6, label: { en: 'Models listed', es: 'Modelos listados', de: 'Aufgeführte Modelle', 'zh-Hant': '列出的模型數', 'zh-Hans': '列出的模型数' }, help: { en: 'Today’s tokens by model, where the provider gives them (OpenAI).', es: 'Tokens de hoy por modelo, donde el proveedor los da (OpenAI).', de: 'Heutige Tokens nach Modell, wo der Anbieter sie liefert (OpenAI).', 'zh-Hant': '今日各模型的 token，限服務商有提供者（OpenAI）。', 'zh-Hans': '今日各模型的 token，限服务商有提供的（OpenAI）。' } }),
  }),
  sources: [ACCOUNTS_SOURCE],
  redraw: 'never',
  render(g, ctx) {
    drawBalance(g, ctx, ctx.options);
  },
  // Ambient: worth lighting the panel for only when an account runs low.
  idle: ({ sources }) => !(accountsOf(sources)?.accounts ?? []).some((a) => !a.error && balanceLevel(a) !== 'ok'),
  empty: ({ sources }) => accountsEmpty(sources),
  demo: ({ now, locale }) => ({ sources: { [ACCOUNTS_SOURCE]: accountsDemo(now, locale) } }),
});

export const summaryWidget = defineWidget({
  id: 'summary',
  name: { en: 'AI accounts at a glance', es: 'Cuentas de IA de un vistazo', de: 'KI-Konten auf einen Blick', 'zh-Hant': 'AI 帳戶一覽', 'zh-Hans': 'AI 账户一览' },
  description: {
    en: 'One line per AI account: its balance or this month’s spend, and a word when it runs low or can’t be read. For narrow strips.',
    es: 'Una línea por cuenta de IA: su saldo o el gasto del mes, y una palabra cuando queda poco o no se puede leer. Para tiras estrechas.',
    de: 'Eine Zeile pro KI-Konto: Guthaben oder Ausgaben des Monats, und ein Wort, wenn es knapp wird oder nicht lesbar ist. Für schmale Streifen.',
    'zh-Hant': '每個 AI 帳戶一行：餘額或本月花費，偏低或無法讀取時附上提示。適合窄長條。',
    'zh-Hans': '每个 AI 账户一行：余额或本月消费，偏低或无法读取时附上提示。适合窄长条。',
  },
  icon: 'list',
  category: 'agents',
  tags: ACCOUNT_TAGS,
  size: { min: { w: 140, h: 40 }, preferred: { w: 360, h: 120 } },
  sources: [ACCOUNTS_SOURCE],
  redraw: 'never',
  render(g, ctx) {
    drawSummary(g, ctx);
  },
  idle: ({ sources }) => !(accountsOf(sources)?.accounts ?? []).some((a) => !a.error && balanceLevel(a) !== 'ok'),
  empty: ({ sources }) => accountsEmpty(sources),
  demo: ({ now, locale }) => ({ sources: { [ACCOUNTS_SOURCE]: accountsDemo(now, locale) } }),
});

export const agentsWidget = defineWidget({
  id: 'agents',
  name: { en: 'Coding agents', es: 'Agentes de programación', de: 'Coding-Agenten', 'zh-Hant': '程式設計代理', 'zh-Hans': '编程智能体' },
  description: {
    en: 'Each coding agent on this machine (Claude Code, Codex, Kimi CLI, Qwen Code…): tokens and equivalent cost today, cost this month, and today’s models.',
    es: 'Cada agente de programación de esta máquina (Claude Code, Codex, Kimi CLI, Qwen Code…): tokens y coste equivalente de hoy, coste del mes y los modelos de hoy.',
    de: 'Jeder Coding-Agent auf diesem Rechner (Claude Code, Codex, Kimi CLI, Qwen Code …): Tokens und Kostengegenwert heute, Kosten diesen Monat und die heutigen Modelle.',
    'zh-Hant': '本機每個程式設計代理（Claude Code、Codex、Kimi CLI、Qwen Code……）：今日 token 與等值成本、本月成本，以及今日使用的模型。',
    'zh-Hans': '本机每个编程智能体（Claude Code、Codex、Kimi CLI、Qwen Code……）：今日 token 与等效成本、本月成本，以及今日使用的模型。',
  },
  icon: 'bot',
  category: 'agents',
  tags: ['ccusage', 'codex', 'kimi', 'qwen', 'claude', 'tokens', 'cost'],
  size: { min: { w: 220, h: 100 }, preferred: { w: 480, h: 260 } },
  options: t.object({
    models: t.integer({ default: 3, min: 0, max: 8, label: { en: 'Models listed', es: 'Modelos listados', de: 'Aufgeführte Modelle', 'zh-Hant': '列出的模型數', 'zh-Hans': '列出的模型数' }, help: { en: 'Under the table, if there is room.', es: 'Bajo la tabla, si cabe.', de: 'Unter der Tabelle, wenn Platz ist.', 'zh-Hant': '在表格下方，有空間時顯示。', 'zh-Hans': '在表格下方，有空间时显示。' } }),
    month: t.boolean({ default: true, label: { en: 'Show this month', es: 'Mostrar el mes', de: 'Diesen Monat zeigen', 'zh-Hant': '顯示本月', 'zh-Hans': '显示本月' } }),
  }),
  sources: [AGENTS_SOURCE],
  redraw: 'never',
  render(g, ctx) {
    drawAgents(g, ctx, ctx.options);
  },
  idle: () => true,
  empty: ({ sources }) => agentsEmpty(sources),
  demo: ({ now, locale }) => ({ sources: { [AGENTS_SOURCE]: agentsDemo(now, locale) } }),
});

export default definePlugin({
  id: 'usage',
  name: { en: 'AI usage', es: 'Consumo de IA', de: 'KI-Nutzung', 'zh-Hant': 'AI 用量', 'zh-Hans': 'AI 用量' },
  version: '0.4.0',
  languages: ['en', 'es', 'de', 'zh-Hant', 'zh-Hans'],
  sdk: '^0.2.0',
  permissions: {
    exec: ['ccusage'],
    network: [...new Set(Object.values(PROVIDERS).flatMap((p) => p.hosts))],
    // Claude Code's transcripts (token counts, models, ids and times only), wherever its config folders are.
    files: ['~/.claude/projects', '~/.config/claude/projects', 'user'],
    env: ['CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME'],
  },
  description: {
    en: 'What your AI costs: DeepSeek and Kimi balances, OpenAI spend, and the coding agents on this machine (Claude Code, Codex, Kimi CLI, Qwen Code…) from ccusage.',
    es: 'Lo que te cuesta la IA: saldo de DeepSeek y Kimi, gasto de OpenAI y los agentes de programación de esta máquina (Claude Code, Codex, Kimi CLI, Qwen Code…) según ccusage.',
    de: 'Was dich KI kostet: Guthaben bei DeepSeek und Kimi, Ausgaben bei OpenAI und die Coding-Agenten auf diesem Rechner (Claude Code, Codex, Kimi CLI, Qwen Code …) laut ccusage.',
    'zh-Hant': '你的 AI 花費：DeepSeek 與 Kimi 餘額、OpenAI 花費，以及 ccusage 讀到的本機程式設計代理（Claude Code、Codex、Kimi CLI、Qwen Code……）用量。',
    'zh-Hans': '你的 AI 开销：DeepSeek 与 Kimi 余额、OpenAI 消费，以及 ccusage 读到的本机编程智能体（Claude Code、Codex、Kimi CLI、Qwen Code……）用量。',
  },
  author: 'Kiosko',
  license: 'MIT',
  icon: 'gauge',
  widgets: [railWidget, blocksWidget, balanceWidget, summaryWidget, agentsWidget],
  sources: [ccusageSource, accountsSource, agentsSource],
});
