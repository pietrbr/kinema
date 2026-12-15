"""Step through a built deck in several browser engines; report errors and save mid-transition screenshots.

Usage: uv run --no-project --with playwright python tests/check_browsers.py <deck.tex> <out-dir>
"""

import sys
from pathlib import Path

from check_build import build_deck
from playwright.sync_api import Error, sync_playwright

VIEWPORT = {"width": 1280, "height": 720}
MID = 0.5
STEP_TIMEOUT_MS = 5000
NATIVE_WINDOW = "window.webkit = { messageHandlers: { kinema: { postMessage() {} } } };"
HAS_DRAWON = "document.querySelector('[data-kn-drawon] path') !== null"
DRAWING = "[...document.querySelectorAll('[data-kn-drawon] path')].some((p) => p.style.strokeDasharray)"
HIDDEN_IN_OVERLAY = (
    "[...document.querySelectorAll('#overlay *')]"
    ".filter((e) => getComputedStyle(e).visibility === 'hidden').length"
)
HAS_VIDEO = "document.querySelector('[data-kn-video]') !== null"
VIDEO_ON_POSTER = (
    "(([a, b]) => ['left', 'top', 'width', 'height'].every((k) => Math.abs(a[k] - b[k]) < 1))"
    "(['.kn-video', '[data-kn-video]'].map((s) => document.querySelector(`.page.current ${s}`).getBoundingClientRect()))"
)
VIDEO_HIDDEN = "getComputedStyle(document.querySelector('.page.current .kn-video')).visibility === 'hidden'"
FAKE_MEDIA = """(() => {
  const media = HTMLMediaElement.prototype;
  window.knPauses = 0;
  Object.defineProperty(media, "paused", { get() { return !this.knPlaying; } });
  Object.defineProperty(media, "currentTime", { get() { return this.knTime || 0; }, set(t) { this.knTime = t; } });
  media.play = function () { this.knPlaying = true; this.dispatchEvent(new Event("play")); return Promise.resolve(); };
  media.pause = function () { window.knPauses++; this.knPlaying = false; };
})();"""
CURRENT_VIDEO = "document.querySelector('.page.current video')"
DRAWN_POSTER_SHOWN = f"(v => [getComputedStyle(v).opacity, getComputedStyle(v).backgroundColor, v.poster !== ''])({CURRENT_VIDEO})"
VIDEO_SHOWN = "[...document.querySelectorAll('.kn-video')].some((b) => getComputedStyle(b).visibility !== 'hidden')"
VIDEO_IN_OVERLAY = "document.querySelector('#overlay video') !== null"


def launchers(p):
    yield "chrome", lambda: p.chromium.launch(channel="chrome")
    yield "firefox", lambda: p.firefox.launch()
    yield "webkit", lambda: p.webkit.launch()


def walk(page, url: str, count: int) -> list[int]:
    page.goto(f"{url}?speed=0.3")
    ends = []
    for key in ("ArrowRight", "ArrowLeft"):
        for _ in range(count - 1):
            page.keyboard.press(key)
            page.wait_for_function("!window.kinema.busy", timeout=STEP_TIMEOUT_MS)
        ends.append(page.evaluate("window.kinema.page"))
    return ends


def check_marks(page, url: str) -> list[str]:
    errors = []
    page.add_init_script(NATIVE_WINDOW)
    page.goto(url)
    if page.evaluate("window.kinema.mode") != "laser":
        errors.append("the present window did not start the laser")
    page.keyboard.press("p")
    start = page.evaluate("window.kinema.page")
    page.mouse.move(400, 300)
    page.mouse.down()
    page.mouse.move(500, 350)
    page.mouse.up()
    if page.evaluate("window.kinema.page") != start:
        errors.append("a pen stroke changed the page")
    if page.evaluate("window.kinema.marks") != 1:
        errors.append("a pen stroke left no mark")
    page.keyboard.press("ArrowRight")
    page.wait_for_function("!window.kinema.busy", timeout=STEP_TIMEOUT_MS)
    if page.evaluate("window.kinema.marks") != 0:
        errors.append("a page change kept the pen marks")
    return errors


def check_notes_marks(main, notes) -> list[str]:
    errors = []
    box = notes.locator("#kn-current").bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    notes.keyboard.press("p")
    main.wait_for_function("window.kinema.mode === 'pen'", timeout=STEP_TIMEOUT_MS)
    notes.mouse.move(cx, cy)
    notes.mouse.down()
    notes.mouse.move(cx + 40, cy + 20)
    notes.mouse.up()
    main.wait_for_function("window.kinema.marks === 1", timeout=STEP_TIMEOUT_MS)
    if notes.evaluate("document.querySelectorAll('#kn-marks g path').length") != 1:
        errors.append("a pen stroke in the notes window left no mark there")
    notes.keyboard.press("l")
    notes.mouse.move(cx, cy)
    main.wait_for_function(
        "document.querySelector('#marks circle').getAttribute('visibility') === 'visible'",
        timeout=STEP_TIMEOUT_MS,
    )
    notes.keyboard.press("c")
    main.wait_for_function("window.kinema.marks === 0", timeout=STEP_TIMEOUT_MS)
    main.keyboard.press("Escape")
    notes.wait_for_function("document.body.dataset.mode === 'normal'", timeout=STEP_TIMEOUT_MS)
    return errors


def check_notes(browser, url: str) -> list[str]:
    errors = []
    context = browser.new_context(viewport=VIEWPORT)
    context.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    context.on("weberror", lambda e: errors.append(str(e.error)))
    context.add_init_script(FAKE_MEDIA)
    try:
        main = context.new_page()
        main.goto(url)
        if not main.evaluate("document.body.dataset.notes === 'true'"):
            return errors
        with context.expect_page() as popup:
            main.keyboard.press("n")
        notes = popup.value
        notes.wait_for_selector("#kn-note svg")
        if main.evaluate(HAS_VIDEO):
            notes.keyboard.press("v")
            main.wait_for_function(f"!{CURRENT_VIDEO}.paused", timeout=STEP_TIMEOUT_MS)
            notes.keyboard.press("v")
        notes.keyboard.press("ArrowRight")
        main.wait_for_function("window.kinema.page === 2", timeout=STEP_TIMEOUT_MS)
        notes.wait_for_function(
            "document.getElementById('kn-count').textContent.startsWith('2 /')",
            timeout=STEP_TIMEOUT_MS,
        )
        errors += check_notes_marks(main, notes)
    except Error as exc:
        errors.append(f"the notes window check stopped: {exc.message}")
    finally:
        context.close()
    return errors


def check_credit(page, url: str) -> list[str]:
    page.goto(url)
    if not page.evaluate("document.body.dataset.credit === 'true'"):
        return []
    opacity = "getComputedStyle(document.getElementById('kn-credit')).opacity"
    errors = []
    try:
        page.wait_for_function(f"{opacity} === '1'", timeout=STEP_TIMEOUT_MS)
    except Error:
        errors.append("the credit is not visible on page 1")
    with page.context.expect_page() as popup:
        page.click("#kn-credit")
    popup.value.close()
    if page.evaluate("window.kinema.page") != 1:
        errors.append("a click on the credit moved the deck")
    if page.evaluate("document.querySelectorAll('.page').length") < 2:
        return errors
    page.keyboard.press("ArrowRight")
    try:
        page.wait_for_function(f"{opacity} === '0'", timeout=STEP_TIMEOUT_MS)
    except Error:
        errors.append("the credit is still visible after page 1")
    return errors


def check_video(browser, url: str) -> list[str]:
    errors = []
    page = browser.new_page(viewport=VIEWPORT)
    page.add_init_script(FAKE_MEDIA)
    page.goto(f"{url}?freeze={MID}")
    if not page.evaluate(VIDEO_ON_POSTER):
        errors.append("the video player does not cover its poster")
    page.keyboard.press("ArrowRight")
    if not page.evaluate(VIDEO_HIDDEN):
        errors.append("the video player shows during the zoom")
    if not page.evaluate("window.knPauses"):
        errors.append("the video did not pause when the deck left its page")
    page.close()
    page = browser.new_page(viewport=VIEWPORT)
    page.add_init_script(FAKE_MEDIA)
    page.goto(url)
    if page.evaluate(DRAWN_POSTER_SHOWN) != ["1", "rgba(0, 0, 0, 0)", True]:
        errors.append("the player hides a drawn poster or its own controls before the video plays")
    box = page.locator(".page.current video").bounding_box()
    page.keyboard.press("p")
    page.mouse.move(box["x"] + box["width"] / 3, box["y"] + box["height"] / 3)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.mouse.up()
    if page.evaluate("window.kinema.marks") != 1:
        errors.append("a pen stroke over the video left no mark")
    page.keyboard.press("Escape")
    page.keyboard.press("v")
    page.evaluate(f"{CURRENT_VIDEO}.currentTime = 0.5")
    page.keyboard.press("ArrowRight")
    page.wait_for_function("!window.kinema.busy", timeout=STEP_TIMEOUT_MS)
    if page.evaluate(f"[{CURRENT_VIDEO}.paused, {CURRENT_VIDEO}.currentTime]") != [False, 0.5]:
        errors.append("the video did not keep playing on the next overlay of its frame")
    if not page.evaluate(VIDEO_ON_POSTER):
        errors.append("after the zoom, the video player does not cover its poster")
    page.goto(f"{url}?page=7&freeze={MID}")
    page.keyboard.press("v")
    page.keyboard.press("ArrowRight")
    if not page.evaluate(f"{CURRENT_VIDEO}.paused"):
        errors.append("the video plays on while its player is hidden during a fade")
    page.goto(f"{url}?page=9")
    if page.evaluate(VIDEO_SHOWN):
        errors.append("the player of a covered video shows")
    page.goto(f"{url}?page=10")
    page.keyboard.press("ArrowRight")
    page.wait_for_function("!window.kinema.busy", timeout=STEP_TIMEOUT_MS)
    if not page.evaluate(VIDEO_SHOWN):
        errors.append("a video in a fade scope stays hidden after a transition")
    page.goto(f"{url}?page=12")
    page.keyboard.press("v")
    page.keyboard.press("ArrowRight")
    page.wait_for_function("!window.kinema.busy", timeout=STEP_TIMEOUT_MS)
    if not page.evaluate("[...document.querySelectorAll('.page.current video')].every((v) => v.paused)"):
        errors.append("a covered video plays on the next overlay")
    page.goto(f"{url}?page=1")
    page.locator(".page.current .kn-video:not([data-off]) video").click()
    page.evaluate("document.querySelector('.page.current .kn-video:not([data-off]) video').requestFullscreen()")
    page.keyboard.press("Space")
    page.wait_for_function("!window.kinema.busy", timeout=STEP_TIMEOUT_MS)
    if page.evaluate("window.kinema.page") != 1:
        errors.append("a deck key in a fullscreen video changed the page")
    page.evaluate("document.exitFullscreen()")
    page.goto(f"{url}?page=14")
    if page.evaluate("getComputedStyle(document.querySelector('.page.current .kn-video')).opacity") != "0.5":
        errors.append("the player of a half transparent scope is not half transparent")
    page.keyboard.press("v")
    if page.evaluate("getComputedStyle(document.querySelector('.page.current [data-kn-video]')).visibility") != "hidden":
        errors.append("the poster shows through a playing half transparent video")
    page.goto(f"{url}?page=15")
    page.keyboard.press("v")
    page.evaluate(f"{CURRENT_VIDEO}.currentTime = 0.5")
    for _ in range(2):
        page.keyboard.press("ArrowRight")
        page.wait_for_function("!window.kinema.busy", timeout=STEP_TIMEOUT_MS)
    if page.evaluate(f"[{CURRENT_VIDEO}.paused, {CURRENT_VIDEO}.currentTime]") != [False, 0.5]:
        errors.append("the video did not go on after an overlay where it is covered")
    page.goto(url)
    if page.evaluate(f"{CURRENT_VIDEO}.preload") != "metadata":
        errors.append("the player buffers the whole video before it plays")
    for time, rate in ((0.5, 2), (1.5, 1)):
        page.evaluate(f"(v => {{ v.currentTime = {time}; v.dispatchEvent(new Event('timeupdate')); }})({CURRENT_VIDEO})")
        if page.evaluate(f"{CURRENT_VIDEO}.playbackRate") != rate:
            errors.append(f"fast=0-1x2: at {time} s the speed is not {rate}")
    page.close()
    return errors


def main(tex: Path, out: Path) -> int:
    out.mkdir(parents=True, exist_ok=True)
    url = build_deck(tex).as_uri()
    failed = False
    checked = 0
    with sync_playwright() as p:
        for name, launch in launchers(p):
            try:
                browser = launch()
            except Error as exc:
                print(f"{name:9s} skipped: {exc.message.splitlines()[0]}")
                continue
            errors = []
            page = browser.new_page(viewport=VIEWPORT)
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(url)
            count = page.evaluate("document.querySelectorAll('.page').length")
            drawn = False
            for start in range(1, count):
                page.goto(f"{url}?page={start}&freeze={MID}")
                page.keyboard.press("ArrowRight")
                page.screenshot(path=out / f"{name}-{start:02d}to{start + 1:02d}.png")
                if page.evaluate(VIDEO_SHOWN):
                    errors.append(f"a video player shows during transition {start}->{start + 1}")
                if page.evaluate(VIDEO_IN_OVERLAY):
                    errors.append(f"a copy of the video player in transition {start}->{start + 1}")
                if page.evaluate(HIDDEN_IN_OVERLAY):
                    errors.append(f"hidden overlay element in transition {start}->{start + 1}")
                drawn |= page.evaluate(DRAWING)
            if page.evaluate(HAS_DRAWON) and not drawn:
                errors.append("no drawon path was drawn stroke by stroke")
            try:
                ends = walk(page, url, count)
                page.keyboard.press("?")
                if not page.is_visible("#help"):
                    errors.append("help overlay did not open")
                page.keyboard.press("Escape")
                if page.is_visible("#help"):
                    errors.append("help overlay did not close")
                errors += check_credit(page, url)
                errors += check_marks(page, url)
                errors += check_notes(browser, url)
                if page.evaluate(HAS_VIDEO):
                    errors += check_video(browser, url)
            except Error as exc:
                ends = []
                errors.append(f"navigation stopped: {exc.message.splitlines()[0]}")
            ok = ends == [count, 1] and not errors
            failed |= not ok
            checked += 1
            print(f"{name:9s} {browser.version:16s} pages={count} ends={ends} errors={errors}")
            browser.close()
    if checked == 0:
        print("no browser ran")
        return 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()))
