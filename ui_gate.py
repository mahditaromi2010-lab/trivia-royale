#!/usr/bin/env python3
"""
ui_gate.py — automated, in-browser finishing gate for a built page.

Opens a local or live page with Playwright (already installed in this
environment) at several breakpoints, and reports *objective, re-checkable*
problems: console errors, broken requests, horizontal overflow, missing
alt text, icon-only buttons with no accessible name, undersized tap
targets, missing reduced-motion handling, and layout-shift-prone images.

It does NOT judge taste. It catches the boring, embarrassing bugs that a
screenshot catches and a transcript doesn't — the ones a real visitor
hits in the first five seconds. Run it after every build, before you say
"done."

Usage:
    python3 ui_gate.py <url-or-file> --out seo-reports/<date>-<name> \
        --widths 1440,1024,768,390

<url-or-file> can be an http(s) URL (a running dev server) or a local
HTML file path (opened as file://).

Exit code is 0 even on findings — this is a report tool, not a CI gate;
read report.md and fix what it lists, then run it again.
"""
import argparse
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlparse

try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print("Playwright not found. This environment ships it pre-installed; "
          "if missing, run: pip install playwright --break-system-packages "
          "&& playwright install chromium", file=sys.stderr)
    sys.exit(1)


def to_target_url(raw: str) -> str:
    parsed = urlparse(raw)
    if parsed.scheme in ("http", "https"):
        return raw
    p = Path(raw).resolve()
    if not p.exists():
        print(f"warning: {raw} does not exist as a local file and has no http(s) scheme", file=sys.stderr)
    return p.as_uri()


FINDING = lambda sev, area, where, problem, evidence, fix: {
    "sev": sev, "area": area, "where": where, "problem": problem,
    "evidence": evidence, "fix": fix,
}


def audit_width(page, url, width, out_dir, findings):
    page.set_viewport_size({"width": width, "height": 900})

    console_errors = []
    failed_requests = []
    page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
    page.on("requestfailed", lambda req: failed_requests.append(f"{req.method} {req.url} — {req.failure}"))
    page.on("response", lambda res: failed_requests.append(f"{res.status} {res.url}") if res.status >= 400 else None)

    try:
        page.goto(url, wait_until="networkidle", timeout=20000)
    except Exception as e:
        findings.append(FINDING("P0", "load", url, f"page failed to load at {width}px", str(e),
                                 "fix the crash/timeout before anything else — nothing downstream can be checked"))
        return

    page.wait_for_timeout(500)  # let enter-animations settle before the screenshot

    shot_path = out_dir / f"shot-{width}.png"
    try:
        page.screenshot(path=str(shot_path), full_page=True)
    except Exception:
        pass

    for err in console_errors:
        findings.append(FINDING("P1", "console", f"{width}px", "console.error during load", err,
                                 "open devtools and reproduce; this fires for every real visitor too"))
    for fr in failed_requests[:30]:
        findings.append(FINDING("P1", "network", f"{width}px", "failed or 4xx/5xx request", fr,
                                 "check the path/CDN/env var — a broken asset is invisible in a code review but obvious on screen"))

    # Horizontal overflow (the #1 "why does this look broken on phone" bug)
    overflow = page.evaluate(
        "document.documentElement.scrollWidth > document.documentElement.clientWidth + 1"
    )
    if overflow:
        culprit = page.evaluate("""
            () => {
                const vw = document.documentElement.clientWidth;
                let worst = null, worstDiff = 0;
                document.querySelectorAll('body *').forEach(el => {
                    const r = el.getBoundingClientRect();
                    if (r.right - vw > worstDiff) {
                        worstDiff = r.right - vw;
                        worst = el.tagName + (el.className ? '.' + String(el.className).split(' ')[0] : '');
                    }
                });
                return worst ? `${worst} overflows by ~${Math.round(worstDiff)}px` : 'unknown element';
            }
        """)
        findings.append(FINDING("P0", "layout", f"{width}px", "horizontal scroll / content wider than viewport",
                                 culprit, "give the overflowing element max-width:100% or fix its box model; "
                                 "never ship horizontal scroll on a page that isn't meant to have one"))

    # Images: missing alt, missing dimensions (CLS risk)
    bad_imgs = page.evaluate("""
        () => Array.from(document.querySelectorAll('img')).map(img => ({
            src: img.src.slice(-60),
            missingAlt: !img.hasAttribute('alt'),
            missingDims: !(img.hasAttribute('width') && img.hasAttribute('height')) &&
                         !img.style.aspectRatio && !getComputedStyle(img).aspectRatio.includes('/'),
            broken: img.complete && img.naturalWidth === 0,
        })).filter(i => i.missingAlt || i.missingDims || i.broken)
    """)
    for img in bad_imgs[:20]:
        if img["broken"]:
            findings.append(FINDING("P0", "images", f"{width}px", "image failed to render (0 natural width)",
                                     img["src"], "check the src path/CDN — a broken image reads as a bug, not a placeholder"))
        if img["missingAlt"]:
            findings.append(FINDING("P1", "a11y", f"{width}px", "<img> has no alt attribute",
                                     img["src"], 'add alt="…" (describe it) or alt="" if purely decorative'))
        if img["missingDims"] and not img["broken"]:
            findings.append(FINDING("P2", "performance", f"{width}px", "image has no width/height or aspect-ratio",
                                     img["src"], "set explicit width/height or CSS aspect-ratio to stop layout shift while it loads"))

    # Icon-only interactive elements with no accessible name
    unnamed = page.evaluate("""
        () => {
            const els = Array.from(document.querySelectorAll('button, a[href], [role="button"]'));
            return els.filter(el => {
                const text = el.innerText.trim();
                const hasLabel = el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') || el.title;
                return !text && !hasLabel;
            }).map(el => el.outerHTML.slice(0, 80));
        }
    """)
    for el in unnamed[:15]:
        findings.append(FINDING("P1", "a11y", f"{width}px", "icon-only control with no accessible name",
                                 el, 'add aria-label="<action>" — a screen reader user otherwise hears nothing'))

    # Tap target size (mobile widths only — this is where it actually bites)
    if width <= 480:
        small = page.evaluate("""
            () => {
                const els = Array.from(document.querySelectorAll('button, a[href], [role="button"], input, select'));
                return els.filter(el => {
                    const r = el.getBoundingClientRect();
                    return r.width > 0 && r.height > 0 && (r.width < 44 || r.height < 44);
                }).map(el => {
                    const r = el.getBoundingClientRect();
                    return `${el.tagName.toLowerCase()} "${el.innerText.trim().slice(0,20)}" ${Math.round(r.width)}x${Math.round(r.height)}px`;
                });
            }
        """)
        for s in small[:15]:
            findings.append(FINDING("P2", "touch", f"{width}px", "tap target under 44x44px", s,
                                     "pad the hit area (not necessarily the visible box) to at least 44x44px"))

    # Reduced motion: does the stylesheet even mention it, if the page animates anything?
    has_animation = page.evaluate("""
        () => Array.from(document.querySelectorAll('*')).some(el => {
            const cs = getComputedStyle(el);
            return cs.animationName !== 'none' || parseFloat(cs.transitionDuration) > 0;
        })
    """)
    has_reduced_motion_rule = page.evaluate("""
        () => {
            try {
                for (const sheet of document.styleSheets) {
                    for (const rule of sheet.cssRules || []) {
                        if (rule.media && rule.media.mediaText && rule.media.mediaText.includes('prefers-reduced-motion')) return true;
                    }
                }
            } catch (e) { return 'unknown'; }
            return false;
        }
    """)
    if has_animation and has_reduced_motion_rule is False:
        findings.append(FINDING("P2", "motion", f"{width}px", "page animates but no prefers-reduced-motion rule found",
                                 "no @media (prefers-reduced-motion) in any loaded stylesheet",
                                 "wrap non-essential animation/transition in @media (prefers-reduced-motion: reduce){ ... }"))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("url", help="http(s) URL or local HTML file path")
    ap.add_argument("--widths", default="1440,1024,768,390", help="comma-separated viewport widths to check")
    ap.add_argument("--out", default="ui-gate-report", help="output directory for screenshots + report")
    args = ap.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    widths = [int(w.strip()) for w in args.widths.split(",")]
    target = to_target_url(args.url)

    findings = []
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        for w in widths:
            audit_width(page, target, w, out_dir, findings)
        browser.close()

    counts = {"P0": 0, "P1": 0, "P2": 0}
    for f in findings:
        counts[f["sev"]] = counts.get(f["sev"], 0) + 1

    report = {"target": args.url, "widths": widths, "counts": counts, "findings": findings}
    (out_dir / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False))

    lines = [f"# UI Gate Report — {args.url}", "",
             f"P0 (broken/blocking): {counts['P0']}  ·  P1 (real bug): {counts['P1']}  ·  P2 (polish): {counts['P2']}", ""]
    if not findings:
        lines.append("No objective findings at the checked widths. This does not mean the UI is good — "
                      "it means nothing here is *measurably* broken. Taste, copy, and layout quality still need a human look.")
    for sev in ("P0", "P1", "P2"):
        rows = [f for f in findings if f["sev"] == sev]
        if not rows:
            continue
        lines.append(f"\n## {sev}\n")
        for r in rows:
            lines.append(f"- **[{r['area']}]** {r['where']} — {r['problem']}")
            lines.append(f"  - evidence: `{r['evidence']}`")
            lines.append(f"  - fix: {r['fix']}")
    (out_dir / "report.md").write_text("\n".join(lines), encoding="utf-8")

    print(f"P0={counts['P0']} P1={counts['P1']} P2={counts['P2']}  →  {out_dir}/report.md  (screenshots in same folder)")


if __name__ == "__main__":
    main()
