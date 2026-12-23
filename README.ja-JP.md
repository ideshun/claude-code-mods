# Claude Code Mods

ideshun による Claude Code プラグイン、mod、関連ツールのカテゴリ別コレクションです。

## リポジトリ構成

```text
plugins/        インストール可能な Claude Code プラグイン
  turn-timing/  UI プラグイン：コンパクトで設定可能な返信時間
  agent-memory/ メモリプラグイン：Tencent Agent Memory 直結・検索対応チーム/エキスパート選択
mods/           セッション単位の function-hook 実験（予定）
skills/         独立スキル（予定）
agents/         独立エージェント定義（予定）
docs/           共通ドキュメントとスクリーンショット（予定）
```

公開済みプラグインはルートの `.claude-plugin/marketplace.json` に一覧されています。新しい項目はリポジトリ直下ではなく、対応するカテゴリに追加します。

## プラグイン

| プラグイン | カテゴリ | 内容 | 最新リリース |
| --- | --- | --- | --- |
| [turn-timing](plugins/turn-timing/README.ja-JP.md) | UI / 時間計測 | 完了した返信ごとに、合計・思考・回答・ツール時間を返信末尾へ追加 | [v0.1.5](https://github.com/ideshun/claude-code-mods/releases/tag/turn-timing-v0.1.5) |
| [agent-memory](plugins/agent-memory/README.md) | メモリ / ワークフロー | Tencent Agent Memory へ直接接続し、チーム・エキスパート・タスク選択、単一ステップの初回確認＆Ask-Only SDK ピッカー（Orca / T3 Code）、`.agent-memory.json` 固定＆worktree 継承、ワークスペース許可/除外リスト、L3/L2/L1・共有メモリリコール、15 種の資産/エキスパートツール、4 タブ管理パネル、ローカル資産インポートを提供 | [v1.0.5](https://github.com/ideshun/claude-code-mods/releases/tag/agent-memory-v1.0.5) |

`turn-timing` は [English](plugins/turn-timing/README.en.md)、[中文](plugins/turn-timing/README.zh-CN.md)、[日本語](plugins/turn-timing/README.ja-JP.md)、`agent-memory` は [English](plugins/agent-memory/README.md)、[中文](plugins/agent-memory/README.zh-CN.md) のドキュメントを提供しています。

## marketplace からインストール

Claude Code のターミナルセッションで次を実行します。

```bash
/plugin marketplace add ideshun/claude-code-mods
/plugin install turn-timing@claude-code-mods
/plugin install agent-memory@claude-code-mods
```

user scope を選択し、設定画面でオプションを完了してください。現在のセッションで有効になり、以降の新規セッションでも user scope から自動的に読み込まれます。

更新時：

```bash
/plugin marketplace update claude-code-mods
/plugin update turn-timing@claude-code-mods
/plugin update agent-memory@claude-code-mods
```

Claude Desktop の Code タブでは `/plugin install` を使用できません。ターミナルの Claude Code でインストールするか、開発時はプラグイン README の `--plugin-dir` 手順を使用してください。

## クイックスタート

### turn-timing

インストール後に返信が完了すると、transcript 末尾に次のような短い文字列が追加されます。

![時間と token 指標](plugins/turn-timing/assets/effect.png)

```text
作業 7m23s · 思考 2m18s · 回答 1m57s · 工具 3m8s & Token 9.5M · 入力 9.5M · キャッシュ 9.2M (98%) · 出力 40k
```

token 指標は既定で有効です（`showTokens`）。Plugins 設定の Language には `Auto`、`中文`、`English`、`日本語`、`Custom` が表示されます。既定値は `English` です。`Auto` は `LANG` / `LC_ALL` / `LC_MESSAGES` が明示的に中国語または日本語の場合のみ切り替え、`Custom` は四つのカスタムラベルを使用します。

### agent-memory

プラグイン設定（`/plugin` または Desktop の **Plugins → Agent memory → Settings**）で `Memory Hub URL`、`Instance ID`、`User Key`（`sk-mem-...`）を入力すると、入力欄直上にチーム／エキスパート選択バーが表示されます。`/expert` で 4 タブ管理パネルを開けます。詳細は [agent-memory README](plugins/agent-memory/README.md)（[中文文档](plugins/agent-memory/README.zh-CN.md)）を参照してください。

## 開発

対象ホストと一致する Claude Code バージョンを使用してください。このリポジトリは Claude Desktop Code タブ同梱の Claude Code 2.1.321+ function-hook API を対象としています（2.1.332 で検証済み）。

```bash
./scripts/verify.sh
# 個別実行:
claude plugin validate plugins/turn-timing
claude plugin test plugins/turn-timing
claude plugin validate plugins/agent-memory
claude plugin test plugins/agent-memory
```

## ライセンス

MIT。各プラグインフォルダーのライセンスを参照してください。
