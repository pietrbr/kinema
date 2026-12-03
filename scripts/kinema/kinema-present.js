// Opens a kinema deck in a borderless macOS window with the slide aspect ratio.
// Usage: osascript -l JavaScript kinema-present.js <deck.html>
ObjC.import("Cocoa");
ObjC.import("WebKit");

const SCREEN_FRACTION = 0.8;
const DRAG_INTERVAL_S = 1 / 60;

ObjC.registerSubclass({
  name: "KinemaWindow",
  superclass: "NSWindow",
  methods: {
    canBecomeKeyWindow: { types: ["bool", []], implementation: () => true },
  },
});

let presentWindow = null;
let deckView = null;
let notesWindow = null;
let notesView = null;
let deckPath = "";
let lastPage = 0;
let menuTarget = null;
let presentActivity = null;

function followMouse() {
  const start = $.NSEvent.mouseLocation;
  const origin = presentWindow.frame.origin;
  const timer = $.NSTimer.scheduledTimerWithTimeIntervalRepeatsBlock(
    DRAG_INTERVAL_S,
    true,
    () => {
      if (Number($.NSEvent.pressedMouseButtons) === 0) {
        timer.invalidate;
        return;
      }
      const now = $.NSEvent.mouseLocation;
      presentWindow.setFrameOrigin(
        $.NSMakePoint(origin.x + now.x - start.x, origin.y + now.y - start.y),
      );
    },
  );
}

function evalIn(view, js) {
  view.evaluateJavaScriptCompletionHandler(js, () => {});
}

function notesScreen() {
  const screens = $.NSScreen.screens;
  for (let i = 0; i < screens.count; i++) {
    if (!screens.objectAtIndex(i).isEqual(presentWindow.screen)) {
      return screens.objectAtIndex(i);
    }
  }
  return presentWindow.screen;
}

function openNotes(page) {
  lastPage = page;
  if (notesWindow) {
    notesWindow.makeKeyAndOrderFront(null);
    notesWindow.makeFirstResponder(notesView);
    evalIn(notesView, `window.kinemaNotes(${page})`);
    return;
  }
  notesWindow = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    notesScreen().visibleFrame,
    $.NSWindowStyleMaskTitled | $.NSWindowStyleMaskClosable |
      $.NSWindowStyleMaskMiniaturizable | $.NSWindowStyleMaskResizable,
    $.NSBackingStoreBuffered,
    false,
  );
  notesWindow.releasedWhenClosed = false;
  notesWindow.title = $("Notes");
  notesView = deckWebView(`notes&page=${page + 1}`);
  notesWindow.contentView = notesView;
  notesWindow.makeKeyAndOrderFront(null);
  notesWindow.makeFirstResponder(notesView);
}

function onMessage(_controller, message) {
  const body = ObjC.deepUnwrap(message.body);
  if (body === "drag") {
    followMouse();
  } else if (body?.kinema === "notes") {
    openNotes(Number(body.page));
  } else if (body?.kinema === "page") {
    lastPage = Number(body.page);
    if (notesView) {
      evalIn(notesView, `window.kinemaNotes(${lastPage})`);
    }
  } else if (body?.kinema === "hello" && notesView) {
    evalIn(notesView, `window.kinemaNotes(${lastPage})`);
  } else if (body?.kinema === "go") {
    evalIn(deckView, `window.kinema.go(${Number(body.delta)})`);
  } else if (body?.kinema === "mark") {
    evalIn(deckView, `window.kinema.mark(${JSON.stringify(body)})`);
  }
}

ObjC.registerSubclass({
  name: "KinemaMenu",
  superclass: "NSObject",
  methods: {
    "closeWindow:": {
      types: ["void", ["id"]],
      implementation: () => {
        if (notesWindow?.isKeyWindow) {
          notesWindow.orderOut(null);
          return;
        }
        $.NSApplication.sharedApplication.terminate(null);
      },
    },
  },
});

ObjC.registerSubclass({
  name: "KinemaMessages",
  superclass: "NSObject",
  methods: {
    "userContentController:didReceiveScriptMessage:": {
      types: ["void", ["id", "id"]],
      implementation: onMessage,
    },
  },
});

function deckWebView(query) {
  const config = $.WKWebViewConfiguration.alloc.init;
  config.userContentController.addScriptMessageHandlerName(
    $.KinemaMessages.alloc.init,
    "kinema",
  );
  const web = $.WKWebView.alloc.initWithFrameConfiguration($.NSZeroRect, config);
  web.autoresizingMask = $.NSViewWidthSizable | $.NSViewHeightSizable;
  const file = $.NSURL.fileURLWithPath(deckPath);
  const parts = $.NSURLComponents.componentsWithURLResolvingAgainstBaseURL(file, true);
  if (query) {
    parts.query = $(query);
  }
  web.loadFileURLAllowingReadAccessToURL(parts.URL, file.URLByDeletingLastPathComponent);
  return web;
}

function slideSize(path) {
  const html = $.NSString.stringWithContentsOfFileEncodingError(
    path,
    $.NSUTF8StringEncoding,
    null,
  ).js;
  if (!html) {
    throw new Error("cannot read " + path);
  }
  const m = html.match(/viewBox=["'][-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)["']/);
  if (!m) {
    throw new Error("no slide in " + path + "; build it with kinema first");
  }
  const pages = html.includes("data-kn-notes=''") ? 2 : 1;
  return { width: Number(m[1]) / pages, height: Number(m[2]) };
}

function frameFor(slide) {
  const area = $.NSScreen.mainScreen.visibleFrame;
  const scale = SCREEN_FRACTION * Math.min(
    area.size.width / slide.width,
    area.size.height / slide.height,
  );
  const w = Math.round(slide.width * scale);
  const h = Math.round(slide.height * scale);
  const x = area.origin.x + (area.size.width - w) / 2;
  const y = area.origin.y + (area.size.height - h) / 2;
  return $.NSMakeRect(x, y, w, h);
}

function appMenu() {
  menuTarget = $.KinemaMenu.alloc.init;
  const bar = $.NSMenu.alloc.init;
  const item = $.NSMenuItem.alloc.init;
  const menu = $.NSMenu.alloc.init;
  menu.addItem(
    $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent("Quit", "terminate:", "q"),
  );
  const close = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent("Close", "closeWindow:", "w");
  close.target = menuTarget;
  menu.addItem(close);
  item.submenu = menu;
  bar.addItem(item);
  return bar;
}

function run(argv) {
  if (argv.length !== 1) {
    throw new Error("usage: kinema --present <deck.html>");
  }
  const path = $(argv[0]).stringByStandardizingPath.js;
  deckPath = path;
  const slide = slideSize(path);
  const frame = frameFor(slide);
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyRegular);
  app.mainMenu = appMenu();

  const win = $.KinemaWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    frame,
    $.NSWindowStyleMaskBorderless | $.NSWindowStyleMaskResizable,
    $.NSBackingStoreBuffered,
    false,
  );
  win.title = $(path).lastPathComponent.stringByDeletingPathExtension;
  win.contentAspectRatio = $.NSMakeSize(slide.width, slide.height);

  presentWindow = win;
  const web = deckWebView("");
  deckView = web;
  // Screen sharing captures the slides window even when another window covers it.
  if (web.respondsToSelector("_setWindowOcclusionDetectionEnabled:")) {
    web._setWindowOcclusionDetectionEnabled(false);
  }
  presentActivity = $.NSProcessInfo.processInfo.beginActivityWithOptionsReason(
    Number($.NSActivityUserInitiated) + Number($.NSActivityLatencyCritical),
    $("presenting"),
  );
  win.contentView = web;
  win.makeKeyAndOrderFront(null);
  win.makeFirstResponder(web);
  app.activateIgnoringOtherApps(true);
  app.run;
}
