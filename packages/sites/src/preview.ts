// The page the site editor's preview frame loads. The web app and the desktop app's drive:// protocol
// both serve it at PREVIEW_PATH, with the same headers as a published site.
//
// The preview used to be an iframe srcdoc, but a srcdoc document inherits the Content-Security-Policy
// of the page around it. The desktop app's policy (default-src 'self') then blocked the draft's
// scripts, stylesheets, fonts and requests, so the preview didn't match the published page. This page
// is a real navigation, so it gets only its own headers.
//
// Each time it loads, it asks the editor for the rendered draft and replaces itself with it. The
// editor loads a new frame for each re-render.

/** Where the web app and the desktop app serve the preview page. */
export const PREVIEW_PATH = '/site-preview'

/** Sent by the preview page when it is ready for the rendered draft. */
export const PREVIEW_READY = 'devdrive:site-preview-ready'
/** Sent by the editor with the rendered draft: `{ type: PREVIEW_RENDER, html }`. */
export const PREVIEW_RENDER = 'devdrive:site-preview-render'

export const PREVIEW_PAGE =
  '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Preview</title><script>\n' +
  'addEventListener("message", function (e) {\n' +
  '  var d = e.data\n' +
  '  if (e.source !== parent || parent === window || !d || d.type !== ' +
  JSON.stringify(PREVIEW_RENDER) +
  ' || typeof d.html !== "string") return\n' +
  '  document.open()\n' +
  '  document.write(d.html)\n' +
  '  document.close()\n' +
  '})\n' +
  'if (parent !== window) parent.postMessage({ type: ' +
  JSON.stringify(PREVIEW_READY) +
  ' }, "*")\n' +
  '</script></head><body></body></html>\n'
