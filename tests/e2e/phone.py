"""Clearway on phones: real pages in Chromium with Playwright's phone profiles (screen size, pixel density, touch,
mobile user agent, GPS), every outside service mocked. Run: python3 tests/e2e/phone.py [profile ...]

Real Safari (WebKit) isn't available in this test environment, so the iPhone profiles check layout, touch and flow
in Chromium; the step-by-step guide has a short checklist for a real iPhone."""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import e2e                                                                    # noqa: E402  (fake services, server, check())
from e2e import Mock, serve, app_copy, check, OUT                             # noqa: E402
from playwright.sync_api import sync_playwright                               # noqa: E402

PROFILES = {
    "iphone-15": ("iPhone 15", False),
    "iphone-se": ("iPhone SE", False),
    "pixel-7": ("Pixel 7", False),
    "galaxy-s8": ("Galaxy S8", False),
    "iphone-15-landscape": ("iPhone 15 landscape", True),
}

LAYOUT_JS = """() => {
  const vw = document.documentElement.clientWidth, out = { overflowX: document.documentElement.scrollWidth - vw, small: [], offscreen: [] };
  for (const el of document.querySelectorAll('button, a, input, select, summary, [role=option]')) {
    const tgt = el.type === 'checkbox' && el.closest('label') ? el.closest('label') : el;   // the whole label row is the tap area
    const r = tgt.getBoundingClientRect(), cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.visibility === 'hidden' || el.closest('[hidden]') || el.closest('.leaflet-control-attribution')) continue;
    if (r.height < 40 && r.width < 40) out.small.push((el.id || el.textContent.trim() || el.tagName).slice(0, 30) + ` ${Math.round(r.width)}x${Math.round(r.height)}`);
    if (r.right > vw + 1 || r.left < -1) out.offscreen.push((el.id || el.textContent.trim() || el.tagName).slice(0, 30));
  }
  return out;
}"""


def layout(page, label):
    L = page.evaluate(LAYOUT_JS)
    check(L["overflowX"] <= 1, f"{label}: nothing wider than the screen" + (f" (overflow {L['overflowX']}px)" if L["overflowX"] > 1 else ""))
    check(not L["offscreen"], f"{label}: no controls cut off the side" + (f": {L['offscreen'][:4]}" if L["offscreen"] else ""))
    check(not L["small"], f"{label}: every control is big enough to tap" + (f": {L['small'][:5]}" if L["small"] else ""))
    hd = page.evaluate("""() => { const h = document.querySelector('.brand h1'), c = document.querySelector('.bar .chip');
      if (!h || !c || !h.offsetParent) return null; const a = h.getBoundingClientRect(), b = c.getBoundingClientRect();
      return { gap: b.left - a.right, clipped: h.scrollWidth > h.clientWidth + 1, chipLines: Math.round(b.height / parseFloat(getComputedStyle(c).lineHeight || 20)) }; }""")
    if hd:
        check(hd["gap"] >= 0 and not hd["clipped"], f"{label}: the app name isn't cut off or covered (gap {hd['gap']:.0f}px)")


def run(p, name):
    device, landscape = PROFILES[name]
    print(f"\n== {name} ({device}) ==")
    mock = Mock("reroute-free")                     # free router: the fastest way passes a 12'6" bridge, the other doesn't
    srv, base = serve(app_copy(False))
    browser = p.chromium.launch()
    d = dict(p.devices[device]); d.pop("default_browser_type", None)
    ctx = browser.new_context(**d, service_workers="block", geolocation={"latitude": 40.0, "longitude": -75.0, "accuracy": 10})
    ctx.grant_permissions(["geolocation"], origin=base.rstrip("/"))
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "404" not in m.text else None)
    ctx.route("**/*", lambda r: mock.handle(r) if not r.request.url.startswith(base) else r.continue_())
    vw, vh = d["viewport"]["width"], d["viewport"]["height"]
    page.add_init_script("""                                                  // a fake microphone that hears "hunts point bronx"
      const FakeSpeech = class { start() { setTimeout(() => { this.onresult?.({ results: [[{ transcript: 'hunts point bronx' }]] }); this.onend?.(); }, 50); } };
      for (const k of ['SpeechRecognition', 'webkitSpeechRecognition']) Object.defineProperty(window, k, { value: FakeSpeech, configurable: true, writable: true });""")
    page.goto(base)
    page.wait_for_selector("#stopList .stop-row input")
    shot = lambda tag: page.screenshot(path=os.path.join(OUT, f"phone-{name}-{tag}.png"))
    check(page.evaluate("matchMedia('(pointer: coarse)').matches") and page.evaluate("'ontouchstart' in window"), "it's a touch screen")
    layout(page, "start screen")
    map_box = page.locator("#map").bounding_box()
    check(map_box and map_box["height"] >= (120 if landscape else 200), f"the map is visible on the start screen ({int(map_box['height']) if map_box else 0}px tall)")
    shot("1-start")

    # address suggestions by touch, and voice
    frm, to = page.locator("#stopList input").nth(0), page.locator("#stopList input").nth(1)
    frm.tap(); frm.fill(""); frm.type("amazon edi", delay=15)
    page.wait_for_selector(".suggest li", timeout=5000)
    page.locator(".suggest li").first.tap()
    check(frm.get_attribute("data-lat") is not None and frm.input_value().startswith("Amazon"), "tapping a suggestion picks it")
    page.locator("#voiceBtn").tap()
    try:
        page.wait_for_function("() => [...document.querySelectorAll('#stopList input')].at(-1).value === 'hunts point bronx'", timeout=3000)
    except Exception:
        print("  DEBUG voice:", page.is_visible("#voiceBtn"), repr(page.inner_text("#status")), errors[-3:], page.evaluate("[...document.querySelectorAll('#stopList input')].map(i => i.value)")); raise
    check("Heard “hunts point bronx”" in page.inner_text("#status"), "🎤 fills the destination from speech")

    # plan by touch
    frm.tap(); frm.fill("40.0, -75.0")
    to.tap(); to.fill("40.0, -74.0")
    page.locator("#planBtn").tap()
    page.wait_for_selector("#results:not([hidden])", timeout=20000)
    page.wait_for_function("() => !document.querySelector('#planBtn').disabled", timeout=20000)
    status = page.inner_text("#status")
    print("  status:", status)
    check(status.startswith("Rerouted around 1 spot"), "plans and reroutes around the low bridge")
    layout(page, "results")
    shot("2-results")
    rbox = page.locator("#results").bounding_box()
    check(rbox is not None, "results are on screen")

    # save a place with the star; it comes first next time
    star = page.locator("#stopList .star").first
    star.scroll_into_view_if_needed(); star.tap()
    check(star.get_attribute("aria-pressed") == "true" and star.inner_text() == "★", "☆ saves the start as a place")
    to.tap(); to.fill("")
    page.wait_for_selector(".suggest li", timeout=3000)
    check("★ Saved" in page.locator(".suggest li").first.inner_text() and "40.0, -75.0" in page.locator(".suggest li").first.inner_text(), "saved place is offered first in an empty address box")
    page.locator(".suggest li").first.tap()
    to.fill("40.0, -74.0")
    page.locator("#planBtn").tap()
    page.wait_for_function("() => !document.querySelector('#planBtn').disabled && document.querySelector('#status').textContent.startsWith('Rerouted')", timeout=20000)

    # find diesel along the route and add it as a stop
    page.locator("#findCard .chip[data-cat=diesel]").scroll_into_view_if_needed()
    page.locator("#findCard .chip[data-cat=diesel]").tap()
    page.wait_for_selector("#findList li", timeout=10000)
    first = page.locator("#findList li").first.inner_text()
    print("  found:", page.inner_text("#findStatus"), "|", first.replace("\n", " "))
    check("Pilot Travel Center" in first and "Truck stop" in first and " mi " in first, "⛽ Diesel lists truck stops near the road, with miles ahead and distance off it")
    layout(page, "find along the route")
    shot("2b-find")
    page.locator("#findList li .add").first.tap()
    page.wait_for_function("() => document.querySelectorAll('#stopList .stop-row').length === 3 && !document.querySelector('#planBtn').disabled", timeout=20000)
    check(page.locator("#stopList input").nth(1).input_value().startswith("Pilot Travel Center"), "Add stop puts it before the destination and replans")

    # drive simulation: banner readable, not covering the speed box, map still visible
    page.locator("#simBtn").scroll_into_view_if_needed()
    page.locator("#simBtn").tap()
    page.wait_for_selector("#banner:not([hidden])", timeout=5000)
    page.wait_for_timeout(600)
    b = page.locator("#banner").bounding_box()
    check(b and b["width"] <= vw and b["y"] >= 0 and b["y"] + b["height"] <= vh + 1, "drive banner fits on the screen")
    fs = page.evaluate("parseFloat(getComputedStyle(document.querySelector('#banner')).fontSize)")
    check(fs >= 18, f"drive banner text is big enough to read at a glance ({fs}px)")
    stop = page.locator("#dbStop").bounding_box()
    check(stop and stop["y"] + stop["height"] <= vh + 1 and stop["y"] >= 0 and stop["height"] >= 44, "a big Stop button is on screen while driving, without scrolling")
    m = page.locator("#map").bounding_box()
    check(m and m["y"] <= 1 and m["height"] >= vh - 2 and m["width"] >= vw - 2, "while driving the map fills the screen")
    check(b["y"] < vh / 2, "the turn card is at the top")
    sp = page.locator("#speedBox").bounding_box(); db = page.locator("#driveBar").bounding_box()
    check(sp and db and sp["y"] + sp["height"] <= db["y"] and (sp["y"] >= b["y"] + b["height"]), "speed box sits between the turn card and the arrival bar")
    check(page.inner_text("#dbEta") != "–" and " mi · " in page.inner_text("#dbLeft"), "arrival time, miles and time left shown")
    layout(page, "driving")
    shot("3-driving")
    page.locator("#dbSaver").tap()
    page.wait_for_timeout(300)
    b2 = page.locator("#banner").bounding_box(); st2 = page.locator("#dbStop").bounding_box(); sv = page.locator("#dbSaver").bounding_box()
    fs2 = page.evaluate("parseFloat(getComputedStyle(document.querySelector('#banner')).fontSize)")
    check(page.evaluate("document.body.classList.contains('saver')") and fs2 >= 24 and b2 and b2["y"] >= 0 and b2["y"] + b2["height"] <= vh + 1,
          f"battery saver: big directions on a black screen ({fs2}px)")
    check(st2 and sv and st2["y"] + st2["height"] <= vh + 1 and sv["height"] >= 44 and sv["x"] >= 0, "battery saver: 🔋 and Stop stay on screen")
    layout(page, "battery saver")
    shot("3b-saver")
    page.locator("#dbSaver").tap()
    page.locator("#dbStop").tap()
    m = page.locator("#map").bounding_box()
    check(m and m["height"] < vh - 50, "after Stop the normal layout comes back")

    # real GPS drive by touch, then off route (free router: it replans from the truck's position)
    page.locator("#gpsBtn").tap()
    for i in (5, 10, 15):                                                # along the planned route
        p = page.evaluate(f"clearway.state.route.coords[{i}]")
        ctx.set_geolocation({"latitude": p[0], "longitude": p[1], "accuracy": 10}); page.wait_for_timeout(250)
    check("Head" in page.inner_text("#banner") or "Arrive" in page.inner_text("#banner") or " in " in page.inner_text("#banner"), "GPS drive shows the next instruction")
    shot("4-gps")
    # while driving: Find opens a sheet over the map; adding a stop replans from where the truck is
    page.locator("#dbFind").tap()
    page.locator("#findCard .chip[data-cat=diesel]").tap()
    page.wait_for_selector("#findList li", timeout=10000)
    sheet = page.locator("#findCard").bounding_box(); bar = page.locator("#driveBar").bounding_box()
    check(sheet and bar and sheet["y"] >= 0 and sheet["y"] + sheet["height"] <= bar["y"] + 1, "Find opens as a sheet above the drive bar")
    shot("4b-find-driving")
    page.locator("#findList li .add").first.tap()
    page.wait_for_function("() => clearway.state.stops[0].label === 'Your position' && !clearway.state.drive?.rerouting", timeout=20000)
    stops = page.evaluate("clearway.state.stops.map(s => s.label)")
    check(stops[1].startswith("Pilot Travel Center") and page.is_visible("#dbStop"), f"adding a stop while driving replans from the truck: {stops}")
    page.locator("#dbStop").tap()

    # settings and truck profile open and usable on a small screen
    page.locator("summary", has_text="Truck profile").tap()
    page.locator("#p-hFt").scroll_into_view_if_needed()
    check(page.locator("#p-hFt").is_visible(), "truck profile opens")
    layout(page, "truck profile")
    shot("5-profile")

    real = [e for e in errors if "favicon" not in e]
    check(not real, "no script errors" + (": " + "; ".join(real[:3]) if real else ""))
    browser.close(); srv.shutdown()


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    with sync_playwright() as p:
        for n in (sys.argv[1:] or list(PROFILES)):
            run(p, n)
    print(f"\n{'ALL PASSED' if not e2e.fails else str(len(e2e.fails)) + ' FAILED'}")
    sys.exit(1 if e2e.fails else 0)
