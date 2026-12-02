"""Build decks with PDF figures (pdftocairo, none, each rejected option), rounded blocks, a
page-anchored shading, notes, and a video.

Usage: uv run --no-project python tests/check_build.py
"""

import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "kinema" / "kinema.lua"
FIGURE = ROOT / "tests" / "fixtures" / "figure.pdf"
TEX_TOOLS = ("texlua", "latex", "dvisvgm", "kpsewhich", "extractbb")
ENGINES = ("latex", "dvilualatex")
REJECTED_OPTIONS = {"natwidth=20bp": "natheight option", "pagebox=mediabox": "crop box"}
DECK = r"""\documentclass{{beamer}}
\usepackage{{kinema}}
\begin{{document}}
\begin{{frame}}{{PDF figure}}\includegraphics[{options}]{{figure}}\end{{frame}}
\end{{document}}
"""
STANDALONE_DECK = r"""\documentclass{beamer}
\usepackage{kinema}
\usepackage{standalone}
\begin{document}
\begin{frame}{Standalone image}\includestandalone[mode=image,width=3cm]{figure}\end{frame}
\end{document}
"""
BLOCK_FILLS = ("#12ab34", "#56cd78")
ROUNDED_DECK = r"""\documentclass{beamer}
\usepackage{kinema}
\setbeamertemplate{blocks}[rounded][shadow]
\definecolor{kntitle}{HTML}{12AB34}\definecolor{knbody}{HTML}{56CD78}
\setbeamercolor{block title}{fg=black,bg=kntitle}\setbeamercolor{block body}{bg=knbody}
\begin{document}
\begin{frame}{Rounded block}\begin{block}{Title}Body\end{block}\end{frame}
\end{document}
"""
VIDEO_SOURCES = "media/demo.mp4|../media/demo.mp4|fast=0-40x2"
VIDEO_DECK = r"""\documentclass{beamer}
\usepackage{kinema}
\begin{document}
\begin{frame}{Video}\tikz{\begin{scope}[video={media/demo.mp4|../media/demo.mp4|fast=0-40x2}]
	\fill[blue] (0,0) rectangle (4,3);\end{scope}}\end{frame}
\end{document}
"""
PAGE_BP = (362.835, 272.126)
BP_TO_PT = 72.27 / 72
TOLERANCE = 0.5
PAGE_SHADING_DECK = r"""\documentclass{beamer}
\usepackage{kinema}
\setbeamertemplate{background canvas}{\tikz[remember picture, overlay]
	\shade[top color=red, bottom color=blue]
	(current page.south west) rectangle (current page.north east);}
\begin{document}
\begin{frame}{Shaded page}Text\end{frame}
\end{document}
"""
NOTES_DECK = r"""\documentclass{beamer}
\usepackage[notes]{kinema}
\begin{document}
\section{Opening}
\begin{frame}{Noted}Text\note{A note.}\end{frame}
\section{Backup}
\note{Outside note.}
\begin{frame}[noframenumbering]{Backup \alert<2>{two}}Text\only<2>{.}\note{A note.}\end{frame}
\end{document}
"""
VERSION = re.search(r"v(\d+\.\d+\.\d+)", (ROOT / "tex/latex/kinema/kinema.sty").read_text())[1]
LETTER = "612 x 792 pts"
PDF_TOOLS = ("pdftotext", "pdfinfo")
NOTES_PDF_TEXT = ("Opening", "1. Noted", "Backup", "Outside note.", "Backup two")
VIEWBOX = re.compile(r"<svg [^>]*viewBox='[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)'")
SHADING_CENTER = re.compile(r"matrix\(1,0,0,1,([-\d.]+),([-\d.]+)\)'>\s*<g transform='matrix")


def tool_path(tmp: Path, tools: tuple[str, ...]) -> str:
    """A PATH that holds only the given programs."""
    bindir = tmp / "bin"
    shutil.rmtree(bindir, ignore_errors=True)
    bindir.mkdir()
    for tool in tools:
        found = shutil.which(tool)
        if not found:
            sys.exit(f"{tool} not found on PATH")
        (bindir / tool).symlink_to(found)
    return str(bindir)


def build_deck(tex: Path) -> Path:
    """Build a deck with the kinema of this repository and return its HTML file."""
    shutil.rmtree(tex.with_suffix(".kinema"), ignore_errors=True)
    result = subprocess.run(["texlua", str(SCRIPT), str(tex)], capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit(f"cannot build {tex}\n{result.stderr}")
    return tex.with_suffix(".html")


def build(
    tmp: Path,
    path: str,
    options: str = "width=3cm",
    source: str | None = None,
    engine: str = "latex",
) -> subprocess.CompletedProcess:
    deck = tmp / "deck.tex"
    deck.write_text(source or DECK.format(options=options))
    shutil.rmtree(tmp / "deck.kinema", ignore_errors=True)
    cmd = ["texlua", str(SCRIPT), f"--engine={engine}", str(deck)]
    return subprocess.run(cmd, capture_output=True, text=True, env={**os.environ, "PATH": path})


def has_svg_figure(tmp: Path) -> bool:
    html = tmp / "deck.html"
    return html.exists() and "image/svg+xml" in html.read_text()


def off(match: re.Match | None, want: tuple[float, float]) -> bool:
    return not match or any(abs(float(got) - w) > TOLERANCE for got, w in zip(match.groups(), want))


def page_shading_problems(html: str, engine: str) -> list[str]:
    """The page SVG must span the paper and the shading must sit at the page center."""
    problems = []
    size = VIEWBOX.search(html)
    if off(size, PAGE_BP):
        problems.append(
            f"page shading, {engine}: viewBox {size and size.groups()}, expected {PAGE_BP}"
        )
    center = SHADING_CENTER.search(html)
    want = (PAGE_BP[0] * BP_TO_PT / 2, -PAGE_BP[1] * BP_TO_PT / 2)
    if off(center, want):
        problems.append(
            f"page shading, {engine}: center {center and center.groups()}, expected {want}"
        )
    return problems


def main() -> int:
    problems = []
    with tempfile.TemporaryDirectory() as name:
        tmp = Path(name)
        shutil.copy(FIGURE, tmp / "figure.pdf")
        result = build(tmp, tool_path(tmp, TEX_TOOLS + ("pdftocairo",)))
        if result.returncode != 0 or not has_svg_figure(tmp):
            problems.append(f"pdftocairo: no SVG figure in the deck\n{result.stderr}")
        result = build(tmp, tool_path(tmp, TEX_TOOLS + ("pdftocairo",)), source=STANDALONE_DECK)
        if result.returncode != 0 or not has_svg_figure(tmp):
            problems.append(f"standalone mode=image: no SVG figure in the deck\n{result.stderr}")
        result = build(tmp, tool_path(tmp, TEX_TOOLS))
        if result.returncode == 0 or "cannot convert" not in result.stderr:
            problems.append(f"no converter: expected a conversion error\n{result.stderr}")
        for options, message in REJECTED_OPTIONS.items():
            result = build(tmp, os.environ["PATH"], options)
            if result.returncode == 0 or message not in result.stderr.replace("\n", ""):
                problems.append(f"{options}: expected an error naming '{message}'\n{result.stderr}")
        result = build(tmp, os.environ["PATH"], source=ROUNDED_DECK)
        if result.returncode != 0:
            problems.append(f"rounded block: the build failed\n{result.stderr}")
        html = (tmp / "deck.html").read_text().lower()
        for fill in BLOCK_FILLS:
            if html.count(fill) < 2:
                problems.append(f"rounded block: {fill} fills only one part, the cap is black")
        result = build(tmp, os.environ["PATH"], source=VIDEO_DECK)
        if result.returncode != 0:
            problems.append(f"video: the build failed\n{result.stderr}")
        elif not re.search(r"data-kn-video=(['\"])" + re.escape(VIDEO_SOURCES) + r"\1", (tmp / "deck.html").read_text()):
            problems.append("video: the poster group does not carry the video sources")
        for engine in ENGINES:
            result = build(tmp, os.environ["PATH"], source=PAGE_SHADING_DECK, engine=engine)
            if result.returncode != 0:
                problems.append(f"page shading, {engine}: the build failed\n{result.stderr}")
                continue
            problems += page_shading_problems((tmp / "deck.html").read_text(), engine)
            result = build(tmp, os.environ["PATH"], source=NOTES_DECK, engine=engine)
            if result.returncode != 0:
                problems.append(f"notes, {engine}: the build failed\n{result.stderr}")
                continue
            html = (tmp / "deck.html").read_text()
            width = (2 * PAGE_BP[0], PAGE_BP[1])
            if off(VIEWBOX.search(html), width) or "data-kn-notes=''" not in html:
                problems.append(f"notes, {engine}: the page does not hold the slide and the note")
            if not all(shutil.which(tool) for tool in PDF_TOOLS):
                problems.append(f"notes PDF: {' and '.join(PDF_TOOLS)} must be installed")
                continue
            pdf = tmp / "deck-notes.pdf"
            text = subprocess.run(["pdftotext", str(pdf), "-"], capture_output=True, text=True).stdout
            info = subprocess.run(["pdfinfo", str(pdf)], capture_output=True, text=True).stdout
            found = [text.find(want) for want in NOTES_PDF_TEXT]
            if -1 in found or found != sorted(found) or text.count("A note.") != 2 or text.count("1. Noted") != 2 or "Text" in text:
                problems.append(f"notes PDF, {engine}: expected two sections, two slides and three notes, got\n{text}")
            if LETTER not in info:
                problems.append(f"notes PDF, {engine}: expected a letter page, got\n{info}")
            pdf.unlink()
            cmd = ["texlua", str(SCRIPT), "--notes", f"--engine={engine}", str(tmp / "deck.tex")]
            result = subprocess.run(cmd, capture_output=True, text=True)
            if result.returncode != 0 or not pdf.exists():
                problems.append(f"--notes, {engine}: no notes PDF\n{result.stderr}")
            no_notes = NOTES_DECK.replace(r"\note{A note.}", "").replace(r"\note{Outside note.}", "")
            result = build(tmp, os.environ["PATH"], source=no_notes, engine=engine)
            if result.returncode != 0 or pdf.exists():
                problems.append(f"notes PDF, {engine}: a deck without notes kept a notes PDF\n{result.stderr}")
    with tempfile.TemporaryDirectory() as name:
        tmp = Path(name)
        credit = NOTES_DECK.replace("[notes]", "[credit]")
        for source, flag in ((credit, True), (NOTES_DECK, False)):
            result = build(tmp, os.environ["PATH"], source=source)
            if result.returncode != 0:
                problems.append(f"credit {flag}: the build failed\n{result.stderr}")
                continue
            html = (tmp / "deck.html").read_text()
            if f'<meta name="generator" content="kinema {VERSION}">' not in html:
                problems.append(f"credit {flag}: no generator meta tag for {VERSION}")
            if f"Made with" not in html or VERSION not in html.split('id="help"')[1]:
                problems.append(f"credit {flag}: no version line in the help")
            if ("data-kn-credit" in html.split("<script>")[0]) != flag:
                problems.append(f"credit {flag}: wrong credit flag in the deck")
    print("\n".join(problems) or "ok")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
