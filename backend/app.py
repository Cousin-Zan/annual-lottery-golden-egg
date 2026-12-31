# -*- coding: utf-8 -*-
"""
年会抽奖 · 数字抽奖版 · 后端 API
Python Flask + 本地 SQLite (lottery.db)，无需安装数据库服务。
启动: python3 backend/app.py  -> http://127.0.0.1:8001

winner_list 表结构: ticket(中奖号码, 1~total 唯一) / award / prize / round / egg / won_at
lottery_state: total(号码总数) / awards / currentAward / round
"""
import csv
import json
import os
import random
import re
import shutil
import sqlite3
import struct
import subprocess
import threading
import urllib.parse
from datetime import datetime

from flask import Flask, request, jsonify, send_file, send_from_directory

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(APP_DIR, "lottery.db")
WINNERS_CSV = os.path.join(APP_DIR, "中奖名单.csv")
LOG_FILE = os.path.join(APP_DIR, "抽奖日志.log")
SCREENSHOT_DIR = os.path.join(APP_DIR, "抽奖截图")
PRIZE_IMG_DIR = os.path.join(APP_DIR, "奖品图")
PORT = 8001
FILE_LOCK = threading.Lock()
DB_LOCK = threading.Lock()
SCREENSHOT_LOCK = threading.Lock()
CHROME_BIN = None
DEFAULT_TOTAL = 500
MAX_TOTAL = 9999
MAX_AWARD_COUNT = 999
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


def find_browser():
    """寻找本机可用于无头截图的 Chrome / Edge / Chromium。"""
    global CHROME_BIN
    if CHROME_BIN and os.path.isfile(CHROME_BIN):
        return CHROME_BIN
    candidates = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    ]
    for path in candidates:
        if os.path.isfile(path):
            CHROME_BIN = path
            return path
    for name in ("google-chrome", "chromium", "chromium-browser", "chrome"):
        path = shutil.which(name)
        if path:
            CHROME_BIN = path
            return path
    return ""


def capture_result_screenshot(label):
    """截取当前中奖结果页并保存到「抽奖截图」目录，返回文件名。"""
    browser = find_browser()
    if not browser:
        log_event("截图跳过", "未找到 Chrome / Edge / Chromium，无法生成结果截图")
        return None
    os.makedirs(SCREENSHOT_DIR, exist_ok=True)
    safe = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff#_-]+", "_", str(label)).strip("_")[:80]
    fname = "%s_%s.png" % (datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3], safe or "result")
    path = os.path.join(SCREENSHOT_DIR, fname)
    cmd = [
        browser, "--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
        "--window-size=1600,900", "--virtual-time-budget=2200",
        "--screenshot=" + path, "http://127.0.0.1:%d/" % PORT,
    ]
    try:
        subprocess.run(cmd, timeout=25, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    except Exception as exc:
        log_event("截图失败", "%s：%s" % (fname, exc))
        return None
    if os.path.isfile(path) and os.path.getsize(path) > 1000:
        log_event("结果截图", fname)
        return fname
    log_event("截图失败", "未生成有效截图文件：" + fname)
    return None


def schedule_screenshot(label):
    """在后台线程串行截图，不阻塞砸蛋接口响应。"""
    def job():
        with SCREENSHOT_LOCK:
            capture_result_screenshot(label)
    threading.Thread(target=job, daemon=True).start()


def sync_winners_csv():
    """以数据库为准，重新生成本地中奖名单 CSV（可直接用 Excel 打开）。"""
    conn = get_conn()
    rows = conn.execute("""
        SELECT ticket, award, prize, round, egg, won_at
        FROM winner_list ORDER BY won_at ASC, id ASC
    """).fetchall()
    conn.close()
    tmp = WINNERS_CSV + ".tmp"
    with FILE_LOCK:
        with open(tmp, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["序号", "中奖号码", "奖项", "奖品", "轮次", "蛋号", "中奖时间"])
            for i, r in enumerate(rows, 1):
                t = datetime.fromtimestamp(r["won_at"] / 1000).strftime("%Y-%m-%d %H:%M:%S") if r["won_at"] else ""
                writer.writerow([i, r["ticket"], r["award"] or "", r["prize"] or "",
                                 r["round"], r["egg"], t])
        os.replace(tmp, WINNERS_CSV)


def get_conn():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    """首次运行自动建表；若检测到旧版人员名单库，先备份再迁移为号码池。"""
    conn = get_conn()
    is_legacy = bool(conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='user_list'"
    ).fetchone())
    if not is_legacy and conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='winner_list'"
    ).fetchone():
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(winner_list)").fetchall()}
        if "ticket" not in cols:
            is_legacy = True
    if is_legacy:
        conn.close()
        bak = DB_PATH + ".legacy.bak"
        if not os.path.exists(bak):
            shutil.copy2(DB_PATH, bak)
        conn = get_conn()
        # 旧 winner_list 有指向 user_list 的外键；先关外键再重建两张表
        conn.execute("PRAGMA foreign_keys = OFF")
        conn.executescript("""
            DROP TABLE IF EXISTS user_list;
            DROP TABLE IF EXISTS winner_list;
            DELETE FROM lottery_state WHERE key IN ('round', 'drawn_history', 'demo', 'total');
        """)
        conn.execute("PRAGMA foreign_keys = ON")
        log_event("数据库升级", "已检测到旧版人员名单库，备份为 %s，并迁移为数字抽奖版" % os.path.basename(bak))

    conn.executescript("""
        CREATE TABLE IF NOT EXISTS winner_list (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ticket INTEGER NOT NULL UNIQUE,
            award TEXT,
            prize TEXT,
            round INTEGER,
            egg INTEGER,
            won_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS lottery_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
    """)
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
        return "", 204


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


def get_total(conn):
    try:
        total = int(get_state(conn, "total", DEFAULT_TOTAL))
    except (TypeError, ValueError):
        total = DEFAULT_TOTAL
    return max(1, min(MAX_TOTAL, total))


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
    """按奖项统计已中奖号码个数，作为各奖项完成进度。"""
    rows = conn.execute("SELECT award, COUNT(*) AS c FROM winner_list GROUP BY award").fetchall()
    return {r["award"]: r["c"] for r in rows if r["award"]}


def used_tickets(conn, round_data=None):
    """已中奖号码 + 当前轮已分配号码，均不可再次抽取。"""
    used = {int(r["ticket"]) for r in conn.execute("SELECT ticket FROM winner_list").fetchall()}
    if round_data and isinstance(round_data.get("tickets"), list):
        used.update(int(t) for t in round_data["tickets"])
    return used


def ensure_awards(conn):
    get_awards(conn)
    if get_state(conn, "total") is None:
        set_state(conn, "total", DEFAULT_TOTAL)
        conn.commit()
    if get_state(conn, "currentAward") is None:
        set_state(conn, "currentAward", DEFAULT_AWARDS[0]["name"])
        conn.commit()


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
    total = get_total(conn)
    won = conn.execute("SELECT COUNT(*) AS c FROM winner_list").fetchone()["c"]
    round_data = get_state(conn, "round")
    raw_round_no = int((round_data or {}).get("roundNo", 0) or 0)
    if round_data and not round_data.get("tickets"):
        round_data = None
    awards = get_awards(conn)
    current_award = get_current_award(conn)
    award_progress = award_winner_counts(conn)
    conn.close()
    return jsonify({
        "ok": True,
        "total": total,
        "won": won,
        "left": max(0, total - won),
        "remaining": max(0, total - won),
        "round": round_data,
        "roundNo": raw_round_no,
        "awards": awards,
        "currentAward": current_award,
        "awardProgress": award_progress,
    })


@app.route("/api/winners")
def winners():
    conn = get_conn()
    rows = conn.execute("""
        SELECT id, ticket, award, prize, round, egg, won_at AS "wonAt"
        FROM winner_list ORDER BY won_at DESC, id DESC
    """).fetchall()
    conn.close()
    result = [dict(r) for r in rows]
    for r in result:
        r["wonAt"] = int(r["wonAt"]) if r["wonAt"] else 0
    return jsonify({"ok": True, "winners": result})


# ---------- 号码总数设置 ----------
@app.route("/api/ticket/setup", methods=["POST"])
def ticket_setup():
    data = request.get_json(silent=True) or {}
    total = data.get("total", 0)
    if isinstance(total, bool) or not isinstance(total, int):
        return fail("号码总数必须是整数")
    if total < 1 or total > MAX_TOTAL:
        return fail("号码总数需在 1 ~ %d 之间" % MAX_TOTAL)

    with DB_LOCK:
        conn = get_conn()
        conn.execute("DELETE FROM winner_list")
        conn.execute("DELETE FROM lottery_state WHERE key = 'round'")
        set_state(conn, "total", total)
        conn.commit()
        conn.close()
    sync_winners_csv()
    log_event("号码设置", "号码总数=%d（编号 1~%d），中奖记录与轮次已重置，本地 CSV 已同步" % (total, total))
    return jsonify({"ok": True, "total": total})


# ---------- 抽取（只生成待揭晓号码，砸蛋时才写入中奖表） ----------
def resolve_award_name(conn, round_data, requested=""):
    """砸蛋时确定奖项名：请求参数（须为已配置奖项）优先，否则沿用轮次记录。"""
    req = str(requested or "").strip()
    if req and req in {a.get("name") for a in get_awards(conn)}:
        return req
    return str((round_data or {}).get("award", "") or "").strip()


@app.route("/api/draw", methods=["POST"])
def draw():
    data = request.get_json(silent=True) or {}
    count = data.get("count", 10)
    if isinstance(count, bool) or not isinstance(count, int):
        return fail("数量必须是整数")
    if count < 1 or count > MAX_AWARD_COUNT:
        return fail("抽取数量需在 1 ~ %d 之间" % MAX_AWARD_COUNT)

    with DB_LOCK:
        conn = get_conn()
        awards = get_awards(conn)
        award_name = str(data.get("award", "") or "").strip()
        valid_names = [a["name"] for a in awards]
        if award_name not in valid_names:
            award_name = get_state(conn, "currentAward") or (awards[0]["name"] if awards else "")
            if award_name not in valid_names:
                award_name = ""
        award = next((a for a in awards if a["name"] == award_name),
                     {"name": "", "prize": "", "count": 0})

        if not award_name:
            conn.close()
            return fail("请先在奖项设置中添加奖项")
        done = award_winner_counts(conn).get(award_name, 0)
        target = int(award.get("count", 0) or 0)
        prev_round = get_state(conn, "round") or {}
        tickets = prev_round.get("tickets", []) or []
        smashed = prev_round.get("smashed", []) or []
        pending = max(0, len(tickets) - sum(1 for s in smashed if s))
        if pending > 0:
            conn.close()
            return fail("请先砸完当前轮次剩余的 %d 个金蛋，再开始新一轮" % pending)
        remaining_award = max(0, target - done)
        if target < 1 or remaining_award <= 0:
            conn.close()
            return fail("「%s」已完成 %d / %d 个号码，请切换到其他奖项或调整名额" % (award_name, done, target))

        total = get_total(conn)
        used = used_tickets(conn, prev_round)
        pool = [t for t in range(1, total + 1) if t not in used]
        if not pool:
            conn.close()
            log_event("抽取失败", "号码池已空，全部 %d 个号码均已中奖" % total)
            return fail("号码池已全部抽完，请调高号码总数或清空记录")

        picked = random.sample(pool, min(count, remaining_award, len(pool)))
        round_data = {
            "roundNo": int(prev_round.get("roundNo", 0) or 0) + 1,
            "award": award["name"],
            "prize": award["prize"],
            "tickets": picked,
            "smashed": [False] * len(picked),
            "createdAt": int(datetime.now().timestamp() * 1000),
        }
        set_state(conn, "currentAward", award_name)
        set_state(conn, "round", round_data)
        conn.commit()
        conn.close()

    detail = "%s（%s）第 %d 轮抽取 %d 个号码（该奖项 %d/%d）：%s" % (
        award["name"] or "未设奖项", award["prize"] or "奖品未填写",
        round_data["roundNo"], len(picked), done + len(picked), target,
        "、".join("#%03d" % t for t in picked))
    log_event("抽取", detail)
    return jsonify({
        "ok": True,
        "award": award_name,
        "round": round_data,
        "remaining": max(0, total - len(used) - len(picked)),
        "tickets": picked,
    })


# ---------- 砸蛋（写入中奖表，ticket 唯一防重复） ----------
@app.route("/api/smash", methods=["POST"])
def smash():
    data = request.get_json(silent=True) or {}
    req_award = str(data.get("award", "") or "").strip()
    index = data.get("index", -1)
    if isinstance(index, bool) or not isinstance(index, int):
        return fail("index 无效")

    with DB_LOCK:
        conn = get_conn()
        round_data = get_state(conn, "round")
        tickets = (round_data or {}).get("tickets", []) or []
        if not round_data or index < 0 or index >= len(tickets):
            conn.close()
            return fail("当前轮次或金蛋无效")
        if round_data["smashed"][index]:
            conn.close()
            log_event("砸蛋跳过", "第 %d 轮第 %d 号金蛋已砸开" % (round_data["roundNo"], index + 1))
            return fail("该金蛋已砸开")

        ticket = int(tickets[index])
        won_at = int(datetime.now().timestamp() * 1000)
        award_name = resolve_award_name(conn, round_data, req_award)
        prize = round_data.get("prize", "") or ""
        try:
            conn.execute("""
                INSERT INTO winner_list (ticket, award, prize, round, egg, won_at)
                VALUES (?, ?, ?, ?, ?, ?)
            """, (ticket, award_name, prize, round_data["roundNo"], index + 1, won_at))
        except sqlite3.IntegrityError:
            conn.rollback()
            conn.close()
            log_event("中奖跳过", "号码 #%03d 已中过奖" % ticket)
            return fail("该号码已中过奖，本次已跳过")

        round_data["smashed"][index] = True
        set_state(conn, "round", round_data)
        conn.commit()
        conn.close()

    sync_winners_csv()
    log_event("中奖", "%s（%s）第 %d 轮第 %d 号金蛋 → 号码 #%03d，请求奖项=%s，中奖名单已同步到 CSV"
              % (award_name or "未设奖项", prize or "奖品未填写", round_data["roundNo"],
                 index + 1, ticket, req_award or "未传"))
    schedule_screenshot("R%d_E%d_#%03d" % (round_data["roundNo"], index + 1, ticket))
    return jsonify({
        "ok": True,
        "award": award_name,
        "awardRequested": req_award,
        "winner": {
            "ticket": ticket,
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
    with DB_LOCK:
        conn = get_conn()
        round_data = get_state(conn, "round")
        tickets = (round_data or {}).get("tickets", []) or []
        if not round_data or not tickets:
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
            ticket = int(tickets[i])
            cur = conn.execute("""
                INSERT OR IGNORE INTO winner_list (ticket, award, prize, round, egg, won_at)
                VALUES (?, ?, ?, ?, ?, ?)
            """, (ticket, award_name, prize, round_data["roundNo"], i + 1, won_at))
            if cur.rowcount == 0:
                skipped.append("#%03d（已中奖）" % ticket)
                continue
            smashed[i] = True
            winners.append({
                "ticket": ticket,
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
    log_event("一键全砸", "%s（%s）第 %d 轮砸开 %d 个金蛋，中奖 %d 个号码，请求奖项=%s%s"
              % (award_name or "未设奖项", prize or "奖品未填写", round_data["roundNo"],
                 len(indexes), len(winners), req_award or "未传",
                 "，跳过：" + "、".join(skipped) if skipped else ""))
    if winners:
        schedule_screenshot("R%d_ALL_%d" % (round_data["roundNo"], len(winners)))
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
    with DB_LOCK:
        conn = get_conn()
        conn.execute("DELETE FROM winner_list")
        conn.execute("DELETE FROM lottery_state WHERE key = 'round'")
        conn.commit()
        conn.close()
    sync_winners_csv()
    log_event("清空记录", "中奖号码与抽奖状态已重置，号码总数与奖项配置保留，本地 CSV 已同步")
    return jsonify({"ok": True})


# ---------- 奖项设置 ----------
@app.route("/api/awards")
def awards_api():
    conn = get_conn()
    awards = get_awards(conn)
    current = get_current_award(conn)
    conn.close()
    current_name = current.get("name", "") if isinstance(current, dict) else (current or "")
    return jsonify({"ok": True, "awards": awards, "current": current_name})


def clean_prize_image(raw):
    """把前端传来的奖品图地址规范化为本地 /api/prize-image/<file>；无效则返回空。"""
    if not isinstance(raw, str):
        return ""
    raw = raw.strip()
    prefix = "/api/prize-image/"
    if raw.startswith(prefix):
        raw = raw[len(prefix):]
    fname = os.path.basename(raw)
    if not fname or not re.match(r"^[0-9A-Za-z_\-.]+$", fname) or fname in (".", ".."):
        return ""
    return prefix + fname if os.path.isfile(os.path.join(PRIZE_IMG_DIR, fname)) else ""


def image_dimensions(content, ext):
    """零依赖读取 PNG / JPG / WEBP / GIF 宽高，失败返回 None。"""
    try:
        if ext == ".png" and content[:8] == b"\x89PNG\r\n\x1a\n" and content[12:16] == b"IHDR":
            return struct.unpack(">II", content[16:24])
        if ext == ".gif" and content[:3] == b"GIF":
            return struct.unpack("<HH", content[6:10])
        if ext in {".jpg", ".jpeg"} and content[:2] == b"\xff\xd8":
            i = 2
            while i + 9 < len(content):
                if content[i] != 0xFF:
                    i += 1
                    continue
                while i < len(content) and content[i] == 0xFF:
                    i += 1
                marker = content[i]
                i += 1
                if marker in {0xD8, 0xD9} or 0xD0 <= marker <= 0xD7:
                    continue
                seglen = struct.unpack(">H", content[i:i + 2])[0]
                if seglen < 2 or i + seglen > len(content):
                    return None
                if marker in {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
                              0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}:
                    h, w = struct.unpack(">HH", content[i + 3:i + 7])
                    return w, h
                i += seglen
        if ext == ".webp" and content[:4] == b"RIFF" and content[8:12] == b"WEBP":
            chunk = content[12:16]
            # VP8X 扩展头：flags(20) + 保留3字节(21..23) + 画布宽-1(24..26) + 画布高-1(27..29)
            if chunk == b"VP8X" and len(content) >= 30:
                w = int.from_bytes(content[24:27], "little") + 1
                h = int.from_bytes(content[27:30], "little") + 1
                return w, h
            if chunk == b"VP8 " and len(content) >= 30:
                w = struct.unpack("<H", content[26:28])[0] & 0x3FFF
                h = struct.unpack("<H", content[28:30])[0] & 0x3FFF
                return w, h
            if chunk == b"VP8L" and len(content) >= 25 and content[20] == 0x2F:
                bits = int.from_bytes(content[21:25], "little")
                return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    except Exception:
        return None
    return None


@app.route("/api/awards/image", methods=["POST"])
def upload_award_image():
    f = request.files.get("file")
    if not f or not f.filename:
        return fail("请选择图片文件")
    ext = os.path.splitext(f.filename)[1].lower()
    if ext not in {".png", ".jpg", ".jpeg", ".webp", ".gif"}:
        return fail("仅支持 PNG / JPG / WEBP / GIF 图片")
    content = f.read()
    if not content:
        return fail("图片内容为空")
    if len(content) > 5 * 1024 * 1024:
        return fail("图片不能超过 5MB")
    size = image_dimensions(content, ext)
    if not size or size[0] <= 0 or size[1] <= 0:
        return fail("无法读取图片尺寸，请上传 1:1 的 PNG / JPG / WEBP / GIF 图片")
    if size[0] != size[1]:
        return fail("奖品图必须为 1:1 正方形，当前为 %d×%d" % size)
    os.makedirs(PRIZE_IMG_DIR, exist_ok=True)
    fname = "%s_%s%s" % (datetime.now().strftime("%Y%m%d%H%M%S"), os.urandom(4).hex(), ext)
    with open(os.path.join(PRIZE_IMG_DIR, fname), "wb") as fp:
        fp.write(content)
    log_event("奖品图上传", fname)
    return jsonify({"ok": True, "url": "/api/prize-image/" + fname, "name": fname})


@app.route("/api/prize-image/<filename>")
def prize_image(filename):
    if not re.match(r"^[0-9A-Za-z_\-.]+$", filename) or filename in (".", ".."):
        return fail("文件名无效")
    return send_from_directory(PRIZE_IMG_DIR, filename)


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
        count = a.get("count", 1)
        if isinstance(count, bool) or not isinstance(count, int):
            count = 1
        count = max(1, min(MAX_AWARD_COUNT, count))
        if not name or name in seen:
            continue
        seen.add(name)
        clean.append({"name": name, "prize": prize, "count": count,
                      "image": clean_prize_image(a.get("image"))})
    if not clean:
        return fail("至少需要保留一个奖项")
    current = str(data.get("current", "") or "").strip()
    if current not in seen:
        current = clean[0]["name"]

    with DB_LOCK:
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
                "award": "", "prize": "", "tickets": [], "smashed": [],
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
        "screenshotDir": os.path.basename(SCREENSHOT_DIR),
        "screenshots": len([f for f in os.listdir(SCREENSHOT_DIR) if f.lower().endswith(".png")])
        if os.path.isdir(SCREENSHOT_DIR) else 0,
    })


@app.route("/api/screenshots")
def screenshots_api():
    os.makedirs(SCREENSHOT_DIR, exist_ok=True)
    names = sorted((f for f in os.listdir(SCREENSHOT_DIR) if f.lower().endswith(".png")), reverse=True)
    return jsonify({
        "ok": True,
        "dir": os.path.basename(SCREENSHOT_DIR),
        "screenshots": [{"name": n, "url": "/抽奖截图/" + urllib.parse.quote(n)} for n in names],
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
    print("年会抽奖后端已启动: http://127.0.0.1:%d" % PORT)
    print("SQLite 数据库: " + DB_PATH)
    app.run(host="127.0.0.1", port=PORT, debug=False, threaded=True)
