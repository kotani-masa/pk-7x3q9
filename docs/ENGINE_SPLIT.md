# エンジンとUI・AIの分離（作業メモ）

ブランチ `engine-split`。目的：自動対戦・外部AI（Python等）を、UIなしで同じエンジンに接続できるようにする。

## 現状（2026-12-09 調査）

すでにあるもの：
- `sim/lib/headless.js`：`index.html` の本体スクリプトを画面なしで実行する（`render` などを空にして差し替え）。
- AIは別の vm に隔離。盤面には触れず、JSONで複製した `cpuView`（見える情報だけ）を受け取る。
- 選択は `matchChoice` を通り、記録・再現できる（`debug/match_recorder.js`、`sim/cli/record_match.js` / `replay_match.js`）。

足りないもの：
- 本体（ルール処理）が `index.html` の中にあり、ファイルとして分かれていない。
- 外部から接続する口がない。AIはJSの `ai/*.js` を同じプロセスの別 vm で動かす前提。
- 選択の窓口が `ask`（約74箇所）、`menu`（約54）、`dragE`（約34）、`yn`、`pk` に分かれている。
- 演出待ち（`FXEND` / `fly` / `sleep` など）が処理の途中に入っている。

## 方針

1. 外部エージェント接続口：`CPUX.ctl` と同じ位置に「リモートプレイヤー」を置き、判断のたびに `{view, 質問}` をJSONで出し、答えを受けて続行する（標準入出力のJSON行、またはHTTP）。Pythonは別プロセスのクライアントになる。
2. 選択の窓口を1つ（`choose`）に集約し、質問と答えの形式（JSON）を固定する。`ask` / `menu` / `dragE` / `yn` / `pk` は薄い皮にする。
3. 本体を `engine/` に分け、`index.html` はビルドで1ファイルに組み立てる（配布は今までどおり単一ファイル）。
4. 既存テスト（`node sim/run.js test`、記録の再現）を、各段階で変えずに通す。

Pythonでの再実装は、1〜3の質問・答え形式とカードデータ形式が固まってから検討する。

## 進捗

- 2026-12-09 方針1（外部エージェント接続口）：`node sim/run.js serve`（`sim/cli/serve.js`）を追加。標準入出力のJSON行でエンジンを動かし、`create` / `decide` / `setup` / `pk` / `ask` / `attach` / `menu` / `order` の質問を外へ出して答えを受ける。`sim/lib/headless.js` は `cfg.host` を渡せるようにしただけ（既存の動きは変えていない）。
- 外部エージェントの最小例：`python3 sim/clients/agent_demo.py zoroark dragapult 7`。Python側は標準ライブラリだけで動く。
- 判断のときに渡す `view` には、今できることの一覧 `lg`（出せるたね・つけられるエネルギーと場所・進化・特性・ワザの使用可否 `atk[].ok`・にげる）が入っている。行動は `play` / `ab` / `hab` / `retreat` / `attack` / `end`。
- 未対応：片方だけ外部、もう片方を内蔵AI（`ai/*.js`）にする組み合わせ。`opts` の `legacy` 指定との組み合わせ。
- 次：方針2（選択の窓口を1つに集約）。
