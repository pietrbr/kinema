#!/usr/bin/env texlua
-- kinema: build a self-contained HTML deck from a Beamer source.
-- Usage: kinema [--engine=latex|dvilualatex] [--present | --window | --notes] <file.tex> | --present | --window <file.html>

local lfs = require("lfs")
local mime = require("mime")

local MIME = { png = "image/png", jpg = "image/jpeg", jpeg = "image/jpeg", gif = "image/gif", svg = "image/svg+xml" }
local MAX_LATEX_RUNS = 4
local SVG_PREFIX = "kn-"
local ERROR_LINES = 12
local USAGE = "usage: kinema [--engine=latex|dvilualatex] [--present | --window | --notes] <file.tex> | --present | --window <file.html>"
local MAGIC_ENGINES = { lualatex = "dvilualatex", pdflatex = "latex", latex = "latex", dvilualatex = "dvilualatex" }
local LATEXMKRC = { "latexmkrc", ".latexmkrc" }
local PDF_ENGINES = { latex = "pdflatex", dvilualatex = "lualatex" }
local TARGET = { html = "html", notes = "notes" }
local NOTES_DOC = [[\documentclass[11pt]{article}
\usepackage[letterpaper,margin=1in]{geometry}
\usepackage{amsmath,amssymb,xcolor,beamerarticle}
\setlength\parindent{0pt}
\setlength\parskip{0.6em}
\newcommand\knsection[1]{\section*{#1}}
\newcommand\knframe[2]{\subsection*{\if\relax\detokenize{#2}\relax Slide #1\else #1.\ #2\fi}}
\newcommand\knnote[2]{#1\par\if\relax\detokenize{#2}\relax\else\begin{enumerate}#2\end{enumerate}\fi}
\begin{document}
\input{%s}
\end{document}
]]
local HTML_SETUP = [[\def\pgfsysdriver{pgfsys-dvisvgm.def}]]
  .. [[\PassOptionsToPackage{dvisvgm}{graphicx}\PassOptionsToPackage{dvisvgm}{xcolor}]]

local function log(msg)
  io.stderr:write("kinema: " .. msg .. "\n")
end

local function fail(msg)
  log(msg)
  os.exit(1)
end

local function quote(s)
  return "'" .. s:gsub("'", "'\\''") .. "'"
end

local function capture(cmd)
  local p = io.popen(cmd .. " 2>&1")
  local output = p:read("a")
  return p:close(), output
end

local function exists(path)
  return lfs.attributes(path, "mode") ~= nil
end

local function read(path)
  local f = io.open(path, "rb") or fail("cannot read " .. path)
  local data = f:read("a")
  f:close()
  return data
end

local function write(path, data)
  local f = io.open(path, "wb") or fail("cannot write " .. path)
  f:write(data)
  f:close()
end

local function dirname(path)
  return path:match("^(.*)/[^/]*$") or "."
end

local function replace(s, placeholder, value)
  local i, j = s:find(placeholder, 1, true)
  if not i then
    fail("template has no " .. placeholder)
  end
  return s:sub(1, i - 1) .. value .. s:sub(j + 1)
end

local function physical_dir(path)
  local here = lfs.currentdir()
  if not lfs.chdir(dirname(path)) then
    fail("cannot enter the directory of " .. path)
  end
  local dir = lfs.currentdir()
  lfs.chdir(here)
  return dir
end

local function script_dir()
  local target = lfs.symlinkattributes(arg[0], "target")
  if not target then
    return physical_dir(arg[0])
  end
  return physical_dir(target:sub(1, 1) == "/" and target or dirname(arg[0]) .. "/" .. target)
end

local SCRIPT_DIR = script_dir()
kpse.set_program_name("texlua", "latex")

local function script_file(name)
  local path = SCRIPT_DIR .. "/" .. name
  if exists(path) then
    return path
  end
  return kpse.find_file(name, "texmfscripts") or fail("cannot find " .. name)
end

local function json_string(s)
  return '"' .. s:gsub('[%c"\\]', function(ch)
    return string.format("\\u%04x", ch:byte())
  end) .. '"'
end

local function find_image(name, srcdir)
  if exists(srcdir .. "/" .. name) then
    return srcdir .. "/" .. name
  end
  return kpse.find_file(name, "graphic/figure") or kpse.find_file(name, "tex") or fail("image " .. name .. " not found")
end

local function read_optional(path)
  return exists(path) and read(path) or ""
end

local function run_latex(engine, stem, outdir)
  local cmd = string.format("%s -interaction=nonstopmode -output-directory=%s -jobname=%s %s",
    engine, quote(outdir), quote(stem),
    quote(HTML_SETUP .. "\\def\\knoutdir{" .. stem .. ".kinema/}\\input{" .. stem .. ".tex}"))
  local log_path = outdir .. "/" .. stem .. ".log"
  os.remove(log_path)
  local ok, output = capture(cmd)
  if not exists(log_path) then
    fail(engine .. " did not run:\n" .. output)
  end
  local log = read(log_path)
  if not ok then
    local first = log:find("\n!")
    if not first then
      fail(engine .. " failed; see " .. log_path .. ":\n" .. output:sub(-1500))
    end
    local excerpt = {}
    for line in log:sub(first + 1):gmatch("[^\n]*") do
      excerpt[#excerpt + 1] = line
      if line:match("^l%.%d+") or #excerpt >= ERROR_LINES then
        break
      end
    end
    fail(engine .. " failed; see " .. log_path .. ":\n" .. table.concat(excerpt, "\n"))
  end
  return log
end

local PDFTOCAIRO = "pdftocairo -svg -nocenter -noshrink -f %d -l %d %s %s"

local function pdf_to_svg(input, page, output)
  local ok, output_text = capture(string.format(PDFTOCAIRO, page, page, quote(input), quote(output)))
  if ok and exists(output) then
    return nil
  end
  os.remove(output)
  return output_text
end

-- Converts the PDF figures that the package listed; returns how many SVG files it wrote.
local function convert_pdfs(stem, srcdir, outdir)
  local converted = 0
  local wanted = {}
  for line in read_optional(outdir .. "/" .. stem .. ".knpdf"):gmatch("[^\n]+") do
    local key, page, file = line:match("^(%x+) (%d+) (.+)$")
    if not key then
      goto continue
    end
    local name = SVG_PREFIX .. key .. ".svg"
    wanted[name] = true
    if exists(outdir .. "/" .. name) then
      goto continue
    end
    log("converting " .. file .. " (page " .. page .. ") to SVG")
    local errors = pdf_to_svg(find_image(file, srcdir), tonumber(page), outdir .. "/" .. name)
    if errors then
      fail("cannot convert " .. file .. " (page " .. page .. ") to SVG. Install Poppler (pdftocairo), "
        .. "or put an SVG copy next to the PDF and write \\includegraphics without "
        .. "the extension.\n" .. errors)
    end
    converted = converted + 1
    ::continue::
  end
  for file in lfs.dir(outdir) do
    if file:sub(1, #SVG_PREFIX) == SVG_PREFIX and file:match("^%S+%.svg$") and not wanted[file] then
      os.remove(outdir .. "/" .. file)
    end
  end
  return converted
end

local function run_latex_until_settled(engine, stem, srcdir, outdir)
  local aux = outdir .. "/" .. stem .. ".aux"
  local before = read_optional(aux)
  for run = 1, MAX_LATEX_RUNS do
    log(engine .. " run " .. run)
    local latex_log = run_latex(engine, stem, outdir)
    local converted = convert_pdfs(stem, srcdir, outdir)
    local after = read_optional(aux)
    if converted == 0 and after == before and not latex_log:find("Rerun to", 1, true) then
      return
    end
    before = after
  end
  log("references still changed after " .. MAX_LATEX_RUNS .. " LaTeX runs")
end

local function run_dvisvgm(stem, outdir)
  log("converting the DVI pages to SVG")
  local ok, output = capture(string.format("dvisvgm --page=1- --no-fonts -o %s %s",
    quote(outdir .. "/" .. stem .. "-%p.svg"), quote(outdir .. "/" .. stem .. ".dvi")))
  local page, page_lines = "?", {}
  for line in output:gmatch("[^\n]+") do
    local n = line:match("^processing page (%d+)")
    if n then
      page, page_lines = n, {}
    elseif not line:match("^%s+graphic size:") and not line:match("^%s+output written to")
        and not line:find("PostScript specials ignored", 1, true) then
      page_lines[#page_lines + 1] = line
    end
    if line:find("ERROR", 1, true) then
      log("dvisvgm: page " .. page .. ": " .. line)
    end
  end
  if not ok then
    fail("dvisvgm failed on page " .. page .. ":\n" .. table.concat(page_lines, "\n"))
  end
end

local function svg_pages(stem, outdir)
  local pages = {}
  for file in lfs.dir(outdir) do
    local n = file:match("^" .. stem:gsub("%p", "%%%0") .. "%-(%d+)%.svg$")
    if n then
      pages[#pages + 1] = { n = tonumber(n), path = outdir .. "/" .. file }
    end
  end
  table.sort(pages, function(a, b) return a.n < b.n end)
  return pages
end

local function page_markup(svg, n, srcdir, images)
  svg = svg:sub(svg:find("<svg", 1, true) or fail("no <svg> in page " .. n))
  local prefix = "p" .. n .. "-"
  svg = svg:gsub("(%s)id='", "%1id='" .. prefix)
  svg = svg:gsub("href='#", "href='#" .. prefix)
  svg = svg:gsub("url%(#", "url(#" .. prefix)
  svg = svg:gsub("xlink:href='([^#'][^']*)'", function(name)
    if not images[name] then
      local ext = (name:match("%.(%w+)$") or ""):lower()
      images[name] = "data:" .. (MIME[ext] or "application/octet-stream") .. ";base64," .. (mime.b64(read(find_image(name, srcdir))) or "")
    end
    return "data-kn-src='" .. name .. "'"
  end)
  return '<div class="page">' .. svg .. "</div>"
end

local function present(html, mode)
  if not exists(html) then
    fail("no such file: " .. html)
  end
  if os.name ~= "macosx" then
    fail(mode .. " needs macOS; elsewhere, open the deck in Chrome and share its tab")
  end
  local ok = os.execute(string.format("osascript -l JavaScript %s %s %s",
    quote(script_file("kinema-present.js")), quote(html), mode))
  os.exit(ok and 0 or 1)
end

local function magic_engine(tex)
  local head = read(tex):sub(1, 2000):lower()
  local program = head:match("%%%s*!%s*tex%s+program%s*=%s*(%w+)")
    or head:match("%%%s*!%s*tex%s+ts%-program%s*=%s*(%w+)")
  if program and not MAGIC_ENGINES[program] then
    log("the HTML build cannot use " .. program .. "; using latex")
  end
  return MAGIC_ENGINES[program] or "latex"
end

-- shortcut: reads only ensure_path('TEXINPUTS', ...) lines of latexmkrc, not Perl code.
local function latexmk_inputs(srcdir)
  local paths = {}
  for _, name in ipairs(LATEXMKRC) do
    for line in read_optional(srcdir .. "/" .. name):gmatch("[^\n]+") do
      local args = line:match("^%s*ensure_path%(%s*['\"]TEXINPUTS['\"]%s*,(.*)%)")
      for path in (args or ""):gmatch("['\"]([^'\"]+)['\"]") do
        if not path:find("$", 1, true) then
          paths[#paths + 1] = path
        end
      end
    end
  end
  return paths
end

-- A failed notes PDF only logs.
local function build_notes(srcdir, stem, outdir, engine)
  local notes = outdir .. "/" .. stem .. ".knnotes"
  if not exists(notes) then
    return
  end
  local job = stem .. "-notes"
  local out = srcdir .. "/" .. job .. ".pdf"
  os.remove(out)
  if read(notes) == "" then
    return
  end
  write(outdir .. "/" .. job .. ".tex", string.format(NOTES_DOC, stem .. ".kinema/" .. stem .. ".knnotes"))
  log(engine .. " notes")
  local ok = capture(string.format("%s -interaction=nonstopmode -output-directory=%s %s",
    engine, quote(outdir), quote(outdir .. "/" .. job .. ".tex")))
  if not ok then
    log("the notes PDF failed; see " .. outdir .. "/" .. job .. ".log")
    return
  end
  assert(os.rename(outdir .. "/" .. job .. ".pdf", out))
  print(out)
end

local function build(tex, engine, target)
  if not exists(tex) then
    fail("no such file: " .. tex)
  end
  local srcdir = physical_dir(tex)
  lfs.chdir(srcdir)
  local stem = tex:match("([^/]+)%.tex$") or fail("expected a .tex file")
  engine = engine or magic_engine(stem .. ".tex")
  local outdir = srcdir .. "/" .. stem .. ".kinema"
  lfs.mkdir(outdir)
  local inputs = latexmk_inputs(srcdir)
  local sty = SCRIPT_DIR .. "/../../tex/latex/kinema"
  if exists(sty .. "/kinema.sty") then
    table.insert(inputs, 1, sty .. "//")
  end
  inputs[#inputs + 1] = os.getenv("TEXINPUTS") or ""
  os.setenv("TEXINPUTS", table.concat(inputs, ":"))

  os.remove(outdir .. "/" .. stem .. ".dvi")
  os.remove(outdir .. "/" .. stem .. ".knnotes")
  local bbl = srcdir .. "/" .. stem .. ".bbl"
  if exists(bbl) then
    write(outdir .. "/" .. stem .. ".bbl", read(bbl))
  end
  if target == TARGET.notes then
    log(engine .. " run for the notes")
    run_latex(engine, stem, outdir)
    build_notes(srcdir, stem, outdir, PDF_ENGINES[engine])
    return
  end
  run_latex_until_settled(engine, stem, srcdir, outdir)
  for _, page in ipairs(svg_pages(stem, outdir)) do
    os.remove(page.path)
  end
  run_dvisvgm(stem, outdir)

  local images = {}
  local markup = {}
  for _, page in ipairs(svg_pages(stem, outdir)) do
    markup[#markup + 1] = page_markup(read(page.path), page.n, srcdir, images)
  end
  local entries = {}
  for name, uri in pairs(images) do
    entries[#entries + 1] = json_string(name) .. ":" .. json_string(uri)
  end
  local html = read(script_file("kinema-template.html"))
  local sty_file = exists(sty .. "/kinema.sty") and sty .. "/kinema.sty" or kpse.find_file("kinema.sty", "tex")
  local version = sty_file and read(sty_file):match("\\ProvidesPackage{kinema}%[[^%]]-v([%d.]+)")
  for _ = 1, 2 do
    html = replace(html, "/*VERSION*/", version and " " .. version or "")
  end
  html = replace(html, "/*VIEWER*/", read(script_file("kinema-viewer.js")))
  html = replace(html, "<!--PAGES-->", table.concat(markup, "\n"))
  html = replace(html, "/*IMAGES*/", "{" .. table.concat(entries, ",") .. "}")
  local out = srcdir .. "/" .. stem .. ".html"
  write(out, html)
  print(out .. " (" .. #markup .. " pages)")
  build_notes(srcdir, stem, outdir, PDF_ENGINES[engine])
  return out
end

local function main()
  local engine, file, presenting
  local target = TARGET.html
  for _, a in ipairs(arg) do
    local e = a:match("^%-%-engine=(.+)$")
    if a == "--present" or a == "--window" then
      if presenting and presenting ~= a then
        fail(USAGE)
      end
      presenting = a
    elseif a == "--notes" then
      target = TARGET.notes
    elseif e then
      engine = e
    elseif a:sub(1, 1) == "-" then
      fail("unknown option " .. a)
    else
      file = a
    end
  end
  if engine and not PDF_ENGINES[engine] then
    fail("unsupported engine " .. engine .. "; use latex or dvilualatex")
  end
  if not file or (presenting and target == TARGET.notes) then
    fail(USAGE)
  end
  if presenting and not file:lower():match("%.tex$") then
    present(file, presenting)
  end
  local html = build(file, engine, target)
  if presenting then
    present(html, presenting)
  end
end

main()
