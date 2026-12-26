# -*- coding: utf-8 -*-
"""
年会抽奖 · 后端 API
Python Flask + 本地 SQLite (lottery.db)，无需安装数据库服务。
启动: python3 backend/app.py  -> http://127.0.0.1:8000

user_list 表结构：work_no(工号) / name(姓名) / dept(部门) / is_won(是否中奖)
"""
import csv
import json
import os
import random
import sqlite3
import threading
from datetime import datetime

from flask import Flask, request, jsonify, send_file, send_from_directory

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(APP_DIR, "lottery.db")
WINNERS_CSV = os.path.join(APP_DIR, "中奖名单.csv")
LOG_FILE = os.path.join(APP_DIR, "抽奖日志.log")
FILE_LOCK = threading.Lock()
DEFAULT_AWARDS = [
    {"name": "特等奖", "prize": "", "count": 1},
    {"name": "一等奖", "prize": "", "count": 3},
    {"name": "二等奖", "prize": "", "count": 10},
    {"name": "三等奖", "prize": "", "count": 20},
]
app = Flask(__name__, static_folder=None)


def log_event(event, detail=""):
    """把抽奖过程追加到本地日志文件，并同步打印到后端控制台。"""
    line = "[%s] [%s] %s" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), event, detail)
    with FILE_LOCK:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    print(line, flush=True)


def sync_winners_csv():
    """以数据库为准，重新生成本地中奖名单 CSV（可直接用 Excel 打开）。"""
    conn = get_conn()
    rows = conn.execute("""
        SELECT work_no, name, dept, award, prize, round, egg, won_at
        FROM winner_list ORDER BY won_at ASC, id ASC
    """).fetchall()
    conn.close()
    tmp = WINNERS_CSV + ".tmp"
    with FILE_LOCK:
        with open(tmp, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["序号", "工号", "姓名", "部门", "奖项", "奖品", "轮次", "蛋号", "中奖时间"])
            for i, r in enumerate(rows, 1):
                t = datetime.fromtimestamp(r["won_at"] / 1000).strftime("%Y-%m-%d %H:%M:%S") if r["won_at"] else ""
                writer.writerow([i, r["work_no"], r["name"], r["dept"],
                                 r["award"] or "", r["prize"] or "", r["round"], r["egg"], t])
        os.replace(tmp, WINNERS_CSV)
    return len(rows)


def get_conn():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    """首次运行自动建表，之后沿用同一份本地数据库文件。"""
    conn = get_conn()
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS user_list (
            work_no TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            dept TEXT NOT NULL DEFAULT '未分组',
            is_won INTEGER NOT NULL DEFAULT 0 CHECK (is_won IN (0,1))
        );
        CREATE TABLE IF NOT EXISTS winner_list (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            work_no TEXT NOT NULL UNIQUE REFERENCES user_list(work_no),
            name TEXT NOT NULL,
            dept TEXT,
            round INTEGER,
            egg INTEGER,
            won_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS lottery_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
    """)
    # 兼容旧数据库：补充奖项与奖品字段
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(winner_list)").fetchall()}
    if "award" not in cols:
        conn.execute("ALTER TABLE winner_list ADD COLUMN award TEXT")
    if "prize" not in cols:
        conn.execute("ALTER TABLE winner_list ADD COLUMN prize TEXT")
    conn.commit()
    conn.close()


init_db()
sync_winners_csv()
log_event("服务启动", "数据库=%s，中奖名单=%s，抽奖日志=%s" % (DB_PATH, WINNERS_CSV, LOG_FILE))


@app.after_request
def cors(resp):
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    return resp


@app.before_request
def preflight():
    if request.method == "OPTIONS":
        return jsonify({"ok": True}), 200


def fail(msg, code=400):
    return jsonify({"ok": False, "error": msg}), code


def get_state(conn, key, default=None):
    row = conn.execute("SELECT value FROM lottery_state WHERE key = ?", (key,)).fetchone()
    if not row:
        return default
    try:
        return json.loads(row["value"])
    except (ValueError, TypeError):
        return default


def set_state(conn, key, value):
    conn.execute(
        "INSERT INTO lottery_state (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, json.dumps(value, ensure_ascii=False)),
    )


def get_awards(conn):
    awards = get_state(conn, "awards")
    if not isinstance(awards, list) or not awards:
        awards = [dict(a) for a in DEFAULT_AWARDS]
        set_state(conn, "awards", awards)
        conn.commit()
    return awards


def get_current_award(conn):
    awards = get_awards(conn)
    name = get_state(conn, "currentAward")
    for a in awards:
        if a.get("name") == name:
            return a
    return awards[0] if awards else {"name": "", "prize": "", "count": 0}


def award_winner_counts(conn):
    """按奖项统计已砸蛋中奖人数，作为各奖项完成进度。"""
    rows = conn.execute("SELECT award, COUNT(*) AS c FROM winner_list GROUP BY award").fetchall()
    return {r["award"]: r["c"] for r in rows if r["award"]}


def ensure_awards(conn):
    get_awards(conn)
    if get_state(conn, "currentAward") is None:
        set_state(conn, "currentAward", DEFAULT_AWARDS[0]["name"])
        conn.commit()


def ensure_history(conn):
    """首次使用时，把已中奖人员与当前轮已抽到的人纳入历史，避免重复参与。"""
    history = get_state(conn, "drawn_history")
    if isinstance(history, list):
        return set(str(x) for x in history)
    rows = conn.execute("SELECT work_no FROM winner_list").fetchall()
    history = set(r["work_no"] for r in rows)
    current = get_state(conn, "round") or {}
    history.update(str(x) for x in current.get("assigned", []))
    set_state(conn, "drawn_history", sorted(history))
    conn.commit()
    return history


_conn = get_conn()
ensure_awards(_conn)
_conn.close()


# ---------- 健康检查 ----------
@app.route("/api/health")
def health():
    try:
        conn = get_conn()
        conn.execute("SELECT 1").fetchone()
        conn.close()
        return jsonify({"ok": True, "database": "lottery.db", "file": DB_PATH})
    except Exception as e:
        return fail("数据库不可用: " + str(e), 503)


# ---------- 当前状态 ----------
@app.route("/api/state")
def state():
    conn = get_conn()
    total = conn.execute("SELECT COUNT(*) AS c FROM user_list").fetchone()["c"]
    won = conn.execute("SELECT COUNT(*) AS c FROM user_list WHERE is_won = 1").fetchone()["c"]
    round_data = get_state(conn, "round")
    demo = get_state(conn, "demo", False)
    awards = get_awards(conn)
    current_award = get_current_award(conn)
    award_progress = award_winner_counts(conn)
    history = ensure_history(conn)
    remaining = max(0, total - len(history))
    round_people = []
    if round_data and round_data.get("assigned"):
        nos = round_data["assigned"]
        placeholders = ",".join("?" for _ in nos)
        rows = conn.execute(
            "SELECT work_no, name, dept FROM user_list WHERE work_no IN (%s)" % placeholders,
            nos,
        ).fetchall()
        by_no = {r["work_no"]: r for r in rows}
        round_people = [
            {"workNo": no, "name": by_no[no]["name"], "dept": by_no[no]["dept"]}
            if no in by_no else None
            for no in nos
        ]
    conn.close()
    return jsonify({
        "ok": True,
        "total": total,
        "won": won,
        "left": max(0, total - won),
        "remaining": remaining,
        "round": round_data,
        "roundPeople": round_people,
        "roundNo": round_data.get("roundNo", 0) if round_data else 0,
        "demo": bool(demo),
        "awards": awards,
        "currentAward": current_award,
        "awardProgress": award_progress,
    })


@app.route("/api/winners")
def winners():
    conn = get_conn()
    rows = conn.execute("""
        SELECT id, work_no AS "workNo", name, dept, award, prize, round, egg, won_at AS "wonAt"
        FROM winner_list ORDER BY won_at DESC, id DESC
    """).fetchall()
    conn.close()
    result = [dict(r) for r in rows]
    for r in result:
        r["wonAt"] = int(r["wonAt"]) if r["wonAt"] else 0
    return jsonify({"ok": True, "winners": result})


# ---------- 抽蛋（只从尚未参与的人中抽，不写中奖表） ----------
def resolve_award_name(conn, round_data, requested=""):
    """砸蛋时确定奖项名：请求参数（须为已配置奖项）优先，否则沿用轮次记录。"""
    req = str(requested or "").strip()
    if req and req in {a.get("name") for a in get_awards(conn)}:
        return req
    return str((round_data or {}).get("award", "") or "").strip()


@app.route("/api/draw", methods=["POST"])
def draw():
    data = request.get_json(silent=True) or {}
    try:
        count = int(data.get("count", 10))
    except (TypeError, ValueError):
        return fail("数量必须是整数")
    if count < 1 or count > 60:
        return fail("抽取数量需在 1 ~ 60 之间")

    conn = get_conn()
    awards = get_awards(conn)
    award_name = str(data.get("award", "") or "").strip()
    valid_names = [a["name"] for a in awards]
    if award_name not in valid_names:
        # 参数缺失或无效时回退到当前奖项，避免误传导致无法抽取
        award_name = get_state(conn, "currentAward") or (awards[0]["name"] if awards else "")
        if award_name not in valid_names:
            award_name = ""
    award = next((a for a in awards if a["name"] == award_name),
                 {"name": "", "prize": "", "count": 0})

    # 每个奖项砸完全部金蛋（中奖人数达到设定人数）后才算结束，不允许重复抽取
    if not award_name:
        conn.close()
        return fail("请先在奖项设置中添加奖项")
    done = award_winner_counts(conn).get(award_name, 0)
    target = int(award.get("count", 0) or 0)
    prev_round = get_state(conn, "round") or {}
    assigned = prev_round.get("assigned", []) or []
    smashed = prev_round.get("smashed", []) or []
    pending = max(0, len(assigned) - sum(1 for s in smashed if s))
    if pending > 0:
        conn.close()
        return fail("请先砸完当前轮次剩余的 %d 个金蛋，再开始新一轮" % pending)
    remaining = max(0, target - done)
    if target < 1 or remaining <= 0:
        conn.close()
        return fail("「%s」已完成 %d / %d 人，请切换到其他奖项或调整人数" % (award_name, done, target))
    count = min(count, remaining)

    if award_name:
        set_state(conn, "currentAward", award_name)
    history = ensure_history(conn)
    rows = conn.execute("SELECT work_no, name, dept FROM user_list WHERE is_won = 0").fetchall()
    pool = [dict(r) for r in rows if r["work_no"] not in history]
    if not pool:
        conn.close()
        log_event("抽取失败", "抽奖池已空，所有人员均已参与过")
        return fail("所有人员均已参与过，请清空记录或导入新名单")

    picked = random.sample(pool, min(count, len(pool)))
    round_data = {
        "roundNo": int(prev_round.get("roundNo", 0)) + 1,
        "award": award["name"],
        "prize": award["prize"],
        "assigned": [p["work_no"] for p in picked],
        "smashed": [False] * len(picked),
        "createdAt": int(datetime.now().timestamp() * 1000),
    }
    set_state(conn, "round", round_data)
    history.update(p["work_no"] for p in picked)
    set_state(conn, "drawn_history", sorted(history))
    conn.commit()
    conn.close()
    detail = "%s（%s）第 %d 轮抽取 %d 个金蛋（该奖项 %d/%d）：" % (
        award["name"] or "未设奖项", award["prize"] or "奖品未填写",
        round_data["roundNo"], len(picked), done + len(picked), target)
    detail += "、".join("%s %s（%s）" % (p["work_no"], p["name"], p["dept"]) for p in picked)
    log_event("抽取", detail)
    return jsonify({
        "ok": True,
        "award": award_name,
        "round": round_data,
        "remaining": max(0, len(pool) - len(picked)),
        "people": [
            {"workNo": p["work_no"], "name": p["name"], "dept": p["dept"]}
            for p in picked
        ],
    })


# ---------- 砸蛋（写入中奖表并置 is_won=1） ----------
@app.route("/api/smash", methods=["POST"])
def smash():
    data = request.get_json(silent=True) or {}
    req_award = str(data.get("award", "") or "").strip()
    try:
        index = int(data.get("index", -1))
    except (TypeError, ValueError):
        return fail("index 无效")

    conn = get_conn()
    round_data = get_state(conn, "round")
    if not round_data or index < 0 or index >= len(round_data.get("assigned", [])):
        conn.close()
        return fail("当前轮次或金蛋无效")
    if round_data["smashed"][index]:
        conn.close()
        log_event("砸蛋跳过", "第 %d 轮第 %d 号金蛋已砸开" % (round_data["roundNo"], index + 1))
        return fail("该金蛋已砸开")

    work_no = round_data["assigned"][index]
    person = conn.execute(
        "SELECT work_no, name, dept FROM user_list WHERE work_no = ?", (work_no,)
    ).fetchone()
    if not person:
        conn.close()
        return fail("名单已变更，请重新抽蛋")

    won_at = int(datetime.now().timestamp() * 1000)
    award_name = resolve_award_name(conn, round_data, req_award)
    prize = round_data.get("prize", "") or ""
    try:
        conn.execute("""
            INSERT INTO winner_list (work_no, name, dept, award, prize, round, egg, won_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (person["work_no"], person["name"], person["dept"],
              award_name, prize, round_data["roundNo"], index + 1, won_at))
        conn.execute("UPDATE user_list SET is_won = 1 WHERE work_no = ?", (work_no,))
    except sqlite3.IntegrityError:
        conn.rollback()
        conn.close()
        log_event("中奖跳过", "%s %s 已中过奖" % (person["work_no"], person["name"]))
        return fail("该人员已中过奖，本次已跳过")

    round_data["smashed"][index] = True
    set_state(conn, "round", round_data)
    conn.commit()
    conn.close()
    sync_winners_csv()
    log_event("中奖", "%s（%s）第 %d 轮第 %d 号金蛋 → %s %s（%s），请求奖项=%s，中奖名单已同步到 CSV"
              % (award_name or "未设奖项", prize or "奖品未填写", round_data["roundNo"],
                 index + 1, person["work_no"], person["name"], person["dept"], req_award or "未传"))
    return jsonify({
        "ok": True,
        "award": award_name,
        "awardRequested": req_award,
        "winner": {
            "workNo": person["work_no"],
            "name": person["name"],
            "dept": person["dept"],
            "award": award_name,
            "prize": prize,
            "round": round_data["roundNo"],
            "egg": index + 1,
            "wonAt": won_at,
        },
        "smashed": round_data["smashed"],
    })


# ---------- 一键砸开当前轮全部剩余金蛋 ----------
@app.route("/api/smash/all", methods=["POST"])
def smash_all():
    data = request.get_json(silent=True) or {}
    req_award = str(data.get("award", "") or "").strip()
    conn = get_conn()
    round_data = get_state(conn, "round")
    if not round_data or not round_data.get("assigned"):
        conn.close()
        return fail("当前没有可砸的金蛋")
    smashed = list(round_data.get("smashed", []))
    indexes = [i for i, v in enumerate(smashed) if not v]
    if not indexes:
        conn.close()
        return fail("所有金蛋均已砸开")

    won_at = int(datetime.now().timestamp() * 1000)
    award_name = resolve_award_name(conn, round_data, req_award)
    prize = round_data.get("prize", "") or ""
    winners = []
    skipped = []
    for i in indexes:
        work_no = round_data["assigned"][i]
        person = conn.execute(
            "SELECT work_no, name, dept FROM user_list WHERE work_no = ?", (work_no,)
        ).fetchone()
        if not person:
            skipped.append("%s（名单已变更）" % work_no)
            continue
        cur = conn.execute("""
            INSERT OR IGNORE INTO winner_list (work_no, name, dept, award, prize, round, egg, won_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (person["work_no"], person["name"], person["dept"],
              award_name, prize, round_data["roundNo"], i + 1, won_at))
        if cur.rowcount == 0:
            skipped.append("%s %s（已中过奖）" % (person["work_no"], person["name"]))
            continue
        conn.execute("UPDATE user_list SET is_won = 1 WHERE work_no = ?", (work_no,))
        smashed[i] = True
        winners.append({
            "workNo": person["work_no"],
            "name": person["name"],
            "dept": person["dept"],
            "award": award_name,
            "prize": prize,
            "round": round_data["roundNo"],
            "egg": i + 1,
            "wonAt": won_at,
        })

    round_data["smashed"] = smashed
    set_state(conn, "round", round_data)
    conn.commit()
    conn.close()
    sync_winners_csv()
    log_event("一键全砸", "%s（%s）第 %d 轮砸开 %d 个金蛋，中奖 %d 人，请求奖项=%s%s"
              % (award_name or "未设奖项", prize or "奖品未填写", round_data["roundNo"],
                 len(indexes), len(winners), req_award or "未传",
                 "，跳过：" + "、".join(skipped) if skipped else ""))
    return jsonify({
        "ok": True,
        "award": award_name,
        "awardRequested": req_award,
        "winners": winners,
        "smashed": smashed,
        "skipped": skipped,
    })


# ---------- 清空中奖记录 ----------
@app.route("/api/clear", methods=["POST"])
def clear():
    conn = get_conn()
    conn.execute("DELETE FROM winner_list")
    conn.execute("UPDATE user_list SET is_won = 0")
    conn.execute("DELETE FROM lottery_state WHERE key IN ('round', 'drawn_history')")
    conn.commit()
    conn.close()
    sync_winners_csv()
    log_event("清空记录", "中奖记录、中奖标记与抽奖状态已重置，本地 CSV 已同步")
    return jsonify({"ok": True})


# ---------- 导入名单 ----------
def replace_roster(people, demo=False, label="导入名单"):
    """people: (work_no, name, dept) 三元组"""
    conn = get_conn()
    conn.execute("DELETE FROM winner_list")
    conn.execute("DELETE FROM user_list")
    if people:
        conn.executemany(
            "INSERT INTO user_list (work_no, name, dept, is_won) VALUES (?, ?, ?, 0)",
            people,
        )
    conn.execute("DELETE FROM lottery_state WHERE key NOT IN ('awards', 'currentAward')")
    set_state(conn, "demo", demo)
    conn.commit()
    conn.close()
    sync_winners_csv()
    log_event(label, "名单人数=%d，中奖记录与抽奖状态已重置，本地 CSV 已同步" % len(people))


@app.route("/api/roster/import", methods=["POST"])
def import_roster():
    data = request.get_json(silent=True) or {}
    people = data.get("people")
    if not isinstance(people, list) or not people:
        return fail("人员列表为空或格式错误")
    clean = []
    seen = set()
    auto_no = 1
    for p in people:
        if not isinstance(p, dict):
            continue
        work_no = str(p.get("workNo", "")).strip()
        name = str(p.get("name", "")).strip()
        dept = str(p.get("dept", "")).strip() or "未分组"
        if not work_no:
            while 'A%05d' % auto_no in seen:
                auto_no += 1
            work_no = 'A%05d' % auto_no
        if not name or work_no in seen:
            continue
        seen.add(work_no)
        clean.append((work_no, name, dept))
        auto_no += 1
    if not clean:
        return fail("未解析到有效人员")
    if len(clean) > 20000:
        return fail("单次最多导入 20000 人")
    replace_roster(clean, False, "名单导入")
    return jsonify({"ok": True, "count": len(clean)})


def demo_rows(n=2000):
    surnames = list('王李张刘陈杨黄赵周吴徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹')
    given1 = ['伟','芳','娜','敏','静','丽','强','磊','军','洋','勇','艳','杰','娟','涛','明','超','霞','平','刚','文','辉','俊','峰','晨','宇','轩','欣怡','浩然','子墨']
    given2 = ['华','建','国','秀','志','小','嘉','一','思','雨','梓','子']
    depts = ['产品研发中心','市场营销部','人力资源部','财务管理部','客户成功部','供应链中心','设计中心','数据中台','总裁办','行政部']
    out = []
    for i in range(n):
        s = surnames[(i * 7 + i // 13) % len(surnames)]
        g = given1[(i * 11 + i // 29) % len(given1)] + (given2[(i * 5) % len(given2)] if i % 3 == 0 else '')
        out.append(('E%05d' % (i + 1), s + g, depts[(i * 3 + i // 17) % len(depts)]))
    return out


@app.route("/api/roster/demo", methods=["POST"])
def demo_roster():
    replace_roster(demo_rows(2000), True, "演示名单生成")
    return jsonify({"ok": True, "count": 2000})


# ---------- 奖项设置 ----------
@app.route("/api/awards")
def awards_api():
    conn = get_conn()
    awards = get_awards(conn)
    current = get_current_award(conn)
    conn.close()
    return jsonify({"ok": True, "awards": awards, "current": current})


@app.route("/api/awards/save", methods=["POST"])
def save_awards():
    data = request.get_json(silent=True) or {}
    raw = data.get("awards")
    if not isinstance(raw, list):
        return fail("奖项格式错误")
    clean = []
    seen = set()
    for a in raw:
        if not isinstance(a, dict):
            continue
        name = str(a.get("name", "") or "").strip()
        prize = str(a.get("prize", "") or "").strip()
        try:
            count = int(a.get("count", 1))
        except (TypeError, ValueError):
            count = 1
        count = max(1, min(60, count))
        if not name or name in seen:
            continue
        seen.add(name)
        clean.append({"name": name, "prize": prize, "count": count})
    if not clean:
        return fail("至少需要保留一个奖项")
    current = str(data.get("current", "") or "").strip()
    if current not in seen:
        current = clean[0]["name"]
    conn = get_conn()
    old = get_current_award(conn)
    old_name = old.get("name", "") if isinstance(old, dict) else ""
    switched = old_name != current
    set_state(conn, "awards", clean)
    set_state(conn, "currentAward", current)
    # 切换当前奖项时重置本轮金蛋，让前端回到「点击开始新一轮」的空状态；保留轮次号连续
    if switched:
        prev_round = get_state(conn, "round") or {}
        set_state(conn, "round", {
            "roundNo": int(prev_round.get("roundNo", 0) or 0),
            "award": "", "prize": "", "assigned": [], "smashed": [],
        })
    conn.commit()
    conn.close()
    log_event("奖项设置", "共 %d 个奖项，当前奖项=%s%s" % (
        len(clean), current, "，切换奖项已清空当前轮次" if switched else ""))
    return jsonify({"ok": True, "awards": clean, "current": current, "roundCleared": switched})


# ---------- 本地文件 ----------
@app.route("/api/local-files")
def local_files():
    conn = get_conn()
    winners_count = conn.execute("SELECT COUNT(*) AS c FROM winner_list").fetchone()["c"]
    conn.close()
    return jsonify({
        "ok": True,
        "winnersCsv": os.path.basename(WINNERS_CSV),
        "logFile": os.path.basename(LOG_FILE),
        "winners": winners_count,
        "logLines": sum(1 for _ in open(LOG_FILE, encoding="utf-8")) if os.path.exists(LOG_FILE) else 0,
    })


@app.route("/api/download/winners")
def download_winners():
    sync_winners_csv()
    return send_file(WINNERS_CSV, as_attachment=True, download_name="中奖名单.csv",
                     mimetype="text/csv; charset=utf-8")


@app.route("/api/download/log")
def download_log():
    if not os.path.exists(LOG_FILE):
        log_event("日志下载", "日志文件尚未生成")
    return send_file(LOG_FILE, as_attachment=True, download_name="抽奖日志.log",
                     mimetype="text/plain; charset=utf-8")


# ---------- 静态页面 ----------
@app.route("/")
def index():
    return send_from_directory(APP_DIR, "index.html")


@app.route("/<path:filename>")
def assets(filename):
    return send_from_directory(APP_DIR, filename)


if __name__ == "__main__":
    print("年会抽奖后端已启动: http://127.0.0.1:8000")
    print("SQLite 数据库: " + DB_PATH)
    app.run(host="127.0.0.1", port=8000, debug=False, threaded=True)
