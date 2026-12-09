#!/usr/bin/env python3
"""外部エージェントの最小例。エンジン（node sim/run.js serve）を子プロセスとして起動し、
標準入出力のJSON行で1試合を進める。判断は単純な手順だけ（接続の確認用）。
自分のエージェントを作るときは decide() の中身を置き換える。プロトコルは sim/cli/serve.js の先頭コメントを参照。"""
import json, subprocess, sys, os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))

def decide(seat, view):
    """view['lg'] はエンジンが出す「今できること」の一覧（bench:出せるたね / att:つけられるエネルギー→場所 /
    atk:使えるワザ / retreat など）。ここでは、たねを出す→エネルギーをつける→ワザを使う→終わる、の順に選ぶだけ。"""
    lg = view["lg"]
    ene = {c["u"] for c in view["self"]["hand"] if c["t"] == "ene"}
    if lg.get("bench") and lg.get("room", 0) > 0:
        return {"t": "play", "u": lg["bench"][0], "k": "bench"}
    if not view["fl"].get("eat"):
        for u, places in lg.get("att", {}).items():
            if u in ene and places:
                return {"t": "play", "u": u, "k": places[0]}
    ok = [a for a in lg.get("atk", []) if a.get("ok")]       # ok が真のワザだけが今使える
    if ok:
        return {"t": "attack", "n": ok[-1]["n"]}
    return {"t": "end"}

def main(a="zoroark", b="dragapult", seed=1, max_turn=30):
    p = subprocess.Popen(["node", "sim/run.js", "serve"], cwd=ROOT, stdin=subprocess.PIPE,
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, bufsize=1)
    send = lambda o: (p.stdin.write(json.dumps(o, ensure_ascii=False) + "\n"), p.stdin.flush())
    recv = lambda: json.loads(p.stdout.readline())
    assert recv()["ev"] == "ready"
    send({"cmd": "play", "decks": [a, b], "seed": seed, "maxTurn": max_turn})
    seats, n = {}, 0
    while True:
        m = recv()
        if m.get("ev") == "done": print("結果:", m["result"], "往復", n); break
        if m.get("ev") == "error": print("エラー:", m["error"]); break
        if m["m"] == "create": seats[m["id"]] = m["seat"]; send({"r": None}); continue
        if m.get("notify"): continue
        n += 1
        view = m["args"][0] if m["args"] else None
        send({"r": decide(seats.get(m["id"]), view) if m["m"] == "decide" else None})   # decide以外はエンジンの既定の選択に任せる
    p.stdin.close(); p.wait()

if __name__ == "__main__":
    main(*(sys.argv[1:3] or ["zoroark", "dragapult"]), seed=int(sys.argv[3]) if len(sys.argv) > 3 else 1)
