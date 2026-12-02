# kinema

kinema adds motion to Beamer slides. You give a name to a TikZ scope in your `.tex` file. The PDF build ignores the names and gives the usual overlays. The `kinema` command builds one HTML file, and the browser animates the named shapes from one page to the next.

The name comes from the Greek word *kinema*, which means motion. It is also the root of the word cinema.

The animations are morph, move, camera zoom, fade, and draw-on. A scope can also hold a video, which plays over its poster in the HTML deck. A staged morph zooms into one block of a diagram. Frames can enter with a push or a fade. The HTML file contains all pages, images, and code, so it works offline in any current browser.

To see each feature, open `examples/showcase.html`. Its source is `examples/showcase.tex`, and its PDF build is `examples/showcase.pdf`.

## Quick start

1. Install the package and the `kinema` command. The script links them into your TeX tree and into `~/.local/bin`:

   ```sh
   ./install.sh
   ```

2. Load the package and name the shapes to animate:

   ```latex
   \documentclass{beamer}
   \usepackage{kinema}
   ...
   \only<1>{\begin{scope}[morph=box]\fill[blue] (0,0) circle (1);\end{scope}}
   \only<2>{\begin{scope}[morph=box]\fill[red] (2,0) rectangle (5,2);\end{scope}}
   ```

3. Build the HTML deck. The command writes `talk.html` next to `talk.tex`:

   ```sh
   kinema talk.tex
   ```

4. Open `talk.html` in a browser. Use the arrow keys to move, and press `f` for full screen. Press `?` to see all keys.

To see your `\note` text in a second window, load the package with `\usepackage[notes]{kinema}` and press `n` in the deck. The notes window shows the note, the current slide, the next three slides, and a timer.

To show a small "made with kinema" label on the first page of the HTML deck, load the package with `\usepackage[credit]{kinema}`. The help overlay (`?`) always names kinema and its version.

With the `notes` option, if any slide has a note, the build also writes `talk-notes.pdf`: a letter-size document with a section heading for each Beamer section, a subsection heading for each slide, and the note text below. To write only the notes PDF, which is faster, run `kinema --notes talk.tex`.

To share the deck in a video call on macOS, open it in the present window:

```sh
kinema --present talk.html
```

If the deck has notes, kinema creates a virtual screen with the slide aspect ratio and puts the slides on it. The notes window opens on your screen. In the video call, share the virtual screen. Without notes, the slides open in a window with the slide aspect ratio, and you share that window. To get that window for a deck with notes, run `kinema --window talk.html`. Press `n` in it to open the notes.

You build the PDF as usual, for example with `latexmk`. On Overleaf, upload `kinema.sty` for the PDF build.

## Requirements

kinema needs only a TeX installation, TeX Live or MacTeX, which include `latex`, `dvisvgm`, and `texlua`. For PDF figures, the HTML build also needs `pdftocairo` (from Poppler). kinema was tested on macOS, in Chrome, Firefox, and WebKit.

## Documentation

The manual is `doc/latex/kinema/kinema.pdf`. It describes each key, the rules for names, the timing of each animation, the build options, latexmk integration, the URL parameters, and the known limits.
