// A small script the sites service puts first in every page of a files site.
//
// Published pages run in a sandbox with an opaque origin (headers.ts), where browsers refuse
// localStorage, sessionStorage, document.cookie and history changes to another path. Built apps expect
// all four and often crash without them. The script gives them storage that lasts until the page is
// left, and turns a refused pushState into an ordinary page load of the same address. A refused
// replaceState keeps the current address, because loading there could loop. It does nothing outside the
// sandbox, and it weakens nothing: the page still can't reach another site's data.

/** Part of every page's ETag. Raise it when SHIM changes. */
export const SHIM_VERSION = 1

export const SHIM =
  '<script>' +
  `(function(){var w=window,d=document,s=d.currentScript;s&&s.remove();if(w.origin!=="null")return;
function memory(){var m=new Map;return{getItem:function(k){k=String(k);return m.has(k)?m.get(k):null},
setItem:function(k,v){m.set(String(k),String(v))},removeItem:function(k){m.delete(String(k))},
clear:function(){m.clear()},key:function(i){var k=Array.from(m.keys())[i];return k===undefined?null:k},
get length(){return m.size}}}
["localStorage","sessionStorage"].forEach(function(n){try{w[n].length}catch(e){try{
Object.defineProperty(w,n,{value:memory(),configurable:true})}catch(_){}}});
try{d.cookie}catch(e){try{Object.defineProperty(d,"cookie",{get:function(){return""},set:function(){},configurable:true})}catch(_){}}
var h=w.history,push=h.pushState,replace=h.replaceState;
function refused(e,u){if(u===undefined||u===null||!e||e.name!=="SecurityError")throw e;
var to=new URL(u,d.baseURI);if(to.origin!==w.location.origin)throw e;return to.href}
h.pushState=function(a,t,u){try{return push.call(h,a,t,u)}catch(e){w.location.assign(refused(e,u))}};
h.replaceState=function(a,t,u){try{return replace.call(h,a,t,u)}catch(e){refused(e,u);return replace.call(h,a,t)}};
})()`.replace(/\n/g, '') +
  '</script>'

// Everything that may come before a page's first script: white space, comments, the doctype and the
// opening <html> and <head> tags.
const PROLOG =
  /^\uFEFF?(?:\s|<!--[\s\S]*?-->|<!doctype[^>]*>|<html(?:\s(?:"[^"]*"|'[^']*'|[^'">])*)?>)*(?:<head(?:\s(?:"[^"]*"|'[^']*'|[^'">])*)?>)?/i

/** Adds the script as the first thing in the page's head, so it runs before the page's own scripts. */
export function withShim(html: Buffer): Buffer {
  // The prolog is markup; reading it as Latin-1 keeps byte positions right for any encoding of ASCII.
  const bom = html[0] === 0xef && html[1] === 0xbb && html[2] === 0xbf ? 3 : 0
  const start = html.subarray(bom, bom + 16384).toString('latin1')
  const at = bom + (PROLOG.exec(start)?.[0].length ?? 0)
  return Buffer.concat([html.subarray(0, at), Buffer.from(SHIM), html.subarray(at)])
}
