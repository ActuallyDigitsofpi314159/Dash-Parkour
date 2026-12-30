#!/usr/bin/env python3
# dk-pc-check: while Digits' PC is idle, a local AI model (Ollama) takes a second look at Code Lab
# thumbnails. It only flags: a suspicious one becomes a report for the moderators. Pictures are read
# from the public site and looked at on this PC; nothing is sent to an AI service.
#   python dk-pc-check.py            run once (does nothing unless the PC is idle)
#   python dk-pc-check.py --now N    check up to N now, idle or not, and only print (flags nothing)
#   python dk-pc-check.py --recheck  forget what was checked
import base64, ctypes, json, os, subprocess, sys, time, urllib.request

API = "https://party.digitsandkineto.com/scores/api/lab"
OLLAMA = "http://127.0.0.1:11434"
MODEL = os.environ.get("DK_CHECK_MODEL", "qwen3.8:27b")
HOME = os.path.expanduser("~")
DIR = os.path.join(HOME, "DK-Checks")
SEEN = os.path.join(DIR, "checked.json")
LOG = os.path.join(DIR, "check.log")
KEY = os.path.join(HOME, ".ssh", "dk_check_ed25519")   # on the Pi this key can only file a flag
PI = "dk@192.168.4.44"
IDLE_S = 600
NOWIN = 0x08000000 if os.name == "nt" else 0

PROMPT = """This is a thumbnail of a program made by a child or teenager on a coding website for ages 13 and up.
Most are simple drawings, games, text or shapes, and are fine. Flag it only if it clearly shows one of:
sexual content or nudity; gore or graphic violence; a hate symbol; a slur, sexual insult or bullying message
written in the picture (however it is spelled); or someone's address, phone number or email.
Cartoon game violence, stick figures fighting, skin-coloured shapes and ordinary words are fine.
Answer with: flag (true or false), category, and reason (one short sentence)."""

SHAPE = {"type": "object", "properties": {"flag": {"type": "boolean"}, "category": {"type": "string"}, "reason": {"type": "string"}}, "required": ["flag", "category", "reason"]}


def log(text):
    os.makedirs(DIR, exist_ok=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + text + "\n")
    print(text, flush=True)


def get(url, data=None, timeout=60):
    req = urllib.request.Request(url, data=data, headers={"User-Agent": "dk-pc-check", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def idle_seconds():
    class Last(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint), ("tick", ctypes.c_uint)]
    last = Last(ctypes.sizeof(Last), 0)
    ctypes.windll.user32.GetLastInputInfo(ctypes.byref(last))
    return ((ctypes.windll.kernel32.GetTickCount() - last.tick) & 0xFFFFFFFF) / 1000


def gpu_busy():   # (a game played with a controller doesn't count as input)
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=10, creationflags=NOWIN).stdout
        return int(out.split()[0]) > 30
    except Exception:
        return False


def ollama_up():
    try:
        get(OLLAMA + "/api/version", timeout=3)
        return True
    except Exception:
        pass
    exe = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Ollama", "ollama.exe")
    subprocess.Popen([exe, "serve"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NOWIN)
    for _ in range(30):
        time.sleep(1)
        try:
            get(OLLAMA + "/api/version", timeout=3)
            return True
        except Exception:
            pass
    return False


def look(jpg):
    body = {"model": MODEL, "stream": False, "think": False, "format": SHAPE, "keep_alive": "2m",
            "options": {"temperature": 0, "num_ctx": 4096},
            "messages": [{"role": "user", "content": PROMPT, "images": [base64.b64encode(jpg).decode()]}]}
    return json.loads(json.loads(get(OLLAMA + "/api/chat", json.dumps(body).encode(), 600))["message"]["content"])


def thumbnails():
    for page in range(500):
        j = json.loads(get(API + "/list?sort=recent&page=%d" % page))
        for p in j.get("programs", []):
            if p.get("thumb"):
                yield p
        if not j.get("more"):
            return
        time.sleep(0.3)


def flag(pid, note):
    r = subprocess.run(["ssh", "-i", KEY, "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", PI],
                       input=json.dumps({"id": pid, "note": note[:200]}), capture_output=True, text=True, timeout=60, creationflags=NOWIN)
    return '"ok":true' in r.stdout.replace(" ", "")


def main():
    now = "--now" in sys.argv
    limit = int(sys.argv[sys.argv.index("--now") + 1]) if now else 100000
    if "--recheck" in sys.argv and os.path.exists(SEEN):
        os.remove(SEEN)
    away = lambda: idle_seconds() >= IDLE_S
    if not now and (not away() or gpu_busy()):
        return
    if os.name == "nt":   # (one at a time)
        ctypes.windll.kernel32.CreateMutexW(None, False, "dk-pc-check")
        if ctypes.windll.kernel32.GetLastError() == 183:
            return
    try:
        with open(SEEN, encoding="utf-8") as f:
            seen = json.load(f)
    except Exception:
        seen = {}
    done = flagged = 0
    started = False
    for p in thumbnails():
        if seen.get(p["id"]) == str(p["thumb"]):
            continue
        if done >= limit or (not now and not away()):
            break
        if not started:
            if not ollama_up():
                log("Ollama didn't start")
                return
            started = True
        try:
            jpg = get(API + "/thumb?id=%s&v=%s" % (p["id"], p["thumb"]))
            t = time.time()
            v = look(jpg)
        except Exception as e:
            log("could not check %s: %s" % (p["id"], e))
            done += 1
            continue
        done += 1
        if now:
            print("%5.1fs %s %s | %s: %s" % (time.time() - t, p["id"], "FLAG" if v["flag"] else "ok  ", v["category"], v["reason"]), flush=True)
            continue
        if v["flag"]:
            if not flag(p["id"], "%s: %s" % (v["category"], v["reason"])):
                log("could not file the flag for %s: will try again" % p["id"])
                continue
            flagged += 1
            log("FLAGGED %s (%s: %s)" % (p["id"], v["category"], v["reason"]))
        seen[p["id"]] = str(p["thumb"])
        os.makedirs(DIR, exist_ok=True)
        with open(SEEN, "w", encoding="utf-8") as f:
            json.dump(seen, f)
    if done and not now:
        log("checked %d, flagged %d" % (done, flagged))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        log("stopped: %s" % e)
