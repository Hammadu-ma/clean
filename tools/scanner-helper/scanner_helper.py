#!/usr/bin/env python3
"""
Background staff-ID scanner for the school app.

Runs on the gate computer, minimised, and marks staff attendance for every ID card
scanned — even when the browser is closed or another program is in front.

Two ways to read the scanner:
  --port COM3     Scanner in "USB serial / COM port" mode (recommended). It does not type
                  into other programs at all. Scan the scanner manual's "USB-COM / virtual
                  serial" setup barcode once.
  (no --port)     Scanner in normal keyboard mode. Listens to the keyboard globally and picks
                  out fast scanner bursts that look like STF-0001. Note: the scanner still
                  types the code into whatever window is focused (OS limitation).

Setup:   pip install pyserial pynput
Run:     set SCHOOL_URL=https://your-app.vercel.app
         set SCAN_USER=gate-scanner
         set SCAN_PASS=...
         python scanner_helper.py [--port COM3]
Use a dedicated account whose role has only the "staff_attendance.manage" permission.
"""
import argparse, json, os, re, sys, threading, time, queue
import urllib.request, urllib.error, urllib.parse, http.cookiejar

CODE = re.compile(r"^[A-Z]{2,6}-\d{1,10}$")
MAX_GAP = 0.06  # seconds between keys of one scan

p = argparse.ArgumentParser()
p.add_argument("--url", default=os.environ.get("SCHOOL_URL", ""))
p.add_argument("--user", default=os.environ.get("SCAN_USER", ""))
p.add_argument("--password", default=os.environ.get("SCAN_PASS", ""))
p.add_argument("--port", help="serial port, e.g. COM3 or /dev/ttyACM0")
p.add_argument("--baud", type=int, default=9600)
a = p.parse_args()
if not (a.url and a.user and a.password):
    sys.exit("Set SCHOOL_URL, SCAN_USER and SCAN_PASS (or pass --url/--user/--password).")
BASE = a.url.rstrip("/")

jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

def csrf():
    for c in jar:
        if c.name == "sms_csrf":
            return urllib.parse.unquote(c.value)
    return None

def call(path, body=None, retry=True):
    headers = {"content-type": "application/json", "user-agent": "ScannerHelper/1.0"}
    t = csrf()
    if t: headers["x-csrf-token"] = t
    req = urllib.request.Request(BASE + path, data=json.dumps(body or {}).encode(), headers=headers, method="POST")
    try:
        with opener.open(req, timeout=20) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        payload = {}
        try: payload = json.loads(e.read() or b"{}")
        except Exception: pass
        if retry and e.code in (401, 403) and path != "/api/auth/login":
            if refresh() or login():
                return call(path, body, retry=False)
        return payload or {"ok": False, "error": {"message": f"HTTP {e.code}"}}

def login():
    r = call("/api/auth/login", {"username": a.user, "password": a.password}, retry=False)
    if r.get("ok"): return True
    log("Login failed:", (r.get("error") or {}).get("message", "unknown error"))
    return False

def refresh():
    try:
        return bool(call("/api/auth/session", {}, retry=False).get("ok", True))
    except Exception:
        return False

def log(*m): print(time.strftime("%H:%M:%S"), *m, flush=True)

def beep(ok):
    try:
        import winsound
        winsound.Beep(1200 if ok else 400, 120 if ok else 400)
    except Exception:
        print("\a", end="", flush=True)

jobs = queue.Queue()
last = {"code": "", "t": 0.0}

def worker():
    while True:
        code = jobs.get()
        now = time.time()
        if code == last["code"] and now - last["t"] < 2:  # scanner double-fire
            continue
        last.update(code=code, t=now)
        try:
            r = call("/api/rpc/staff_scan_check_in", {"p_staff_no": code})
        except Exception as e:
            log(code, "network error:", e); beep(False); continue
        if r.get("ok"):
            d = r["data"]
            log(f"{d['full_name']} ({code}) — {'already checked in' if d['already'] else d['status'].upper()}")
            beep(True)
        else:
            log(code, "—", (r.get("error") or {}).get("message", "failed")); beep(False)

def feed(code):
    code = code.strip().upper()
    if CODE.match(code): jobs.put(code)

def run_serial():
    import serial
    log("Reading scanner on", a.port)
    while True:
        try:
            with serial.Serial(a.port, a.baud, timeout=1) as s:
                while True:
                    line = s.readline().decode("ascii", "ignore")
                    if line: feed(line)
        except Exception as e:
            log("Serial error:", e, "— retrying in 3s"); time.sleep(3)

def run_keyboard():
    from pynput import keyboard
    buf, lastk = [], [0.0]
    def on_press(k):
        now = time.time()
        if now - lastk[0] > MAX_GAP: buf.clear()
        lastk[0] = now
        if k == keyboard.Key.enter:
            feed("".join(buf)); buf.clear()
        elif hasattr(k, "char") and k.char:
            buf.append(k.char)
    log("Listening to keyboard-mode scanner (global)")
    with keyboard.Listener(on_press=on_press) as l: l.join()

if __name__ == "__main__":
    if not login(): sys.exit(1)
    log("Signed in. Ready — scan a staff ID card.")
    threading.Thread(target=worker, daemon=True).start()
    run_serial() if a.port else run_keyboard()
