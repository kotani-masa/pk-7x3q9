# 自動対戦・テスト

CPU戦を遊ぶためのフォルダではありません。AIを検証するときに使います。
**入口は `node sim/run.js <コマンド>` に統一しました。** プロジェクトのルートから実行してください。

| 場所 | 役割 |
|---|---|
| `run.js` | 共通の実行入口。`help` で一覧表示 |
| `cli/` | 対戦評価、比較レポート、ログ表示、速度測定 |
| `lib/` | 画面なしの対戦エンジンと共通処理 |
| `tests/` | 判断・ルール処理・情報制限・ファイル構成のテスト |
| `tools/` | デッキ取込と想定リストの生成 |
| `decks/` | 検証に使用する60枚リスト |
| `results/` | 評価結果。要点は `summary.json`。各コマンドの出力もここに保存される |
| `clients/` | 外部エージェントの例（Python）。`node sim/run.js serve` に標準入出力で接続する |
| `docs/` | デッキ書き出しの説明 |

## よく使うコマンド

```bash
node sim/run.js test
node sim/run.js eval 1000 40000
node sim/run.js verify-info
node sim/run.js verify-hidden
node sim/run.js showlog zoroark dragapult 1234
```

`eval` の引数は「相手ごとの試合数」「開始seed」です。結果は標準出力にJSONで表示します。対戦に使うデッキは `decks/*.json` です。

再現用の記録生成と復元：

```bash
node sim/run.js record zoroark dragapult 42 --out match42.pokeca.json
node sim/run.js replay match42.pokeca.json --compare-ai
```

評価のデフォルトは各相手1,000試合です。再現用記録の詳細は `../docs/DEVELOPMENT.md` の「対戦の記録と再現」を参照してください。
