// Zod compiles faster object parsers with new Function when it may, and probes for that the first
// time it parses. index.html's Content-Security-Policy refuses eval, so the probe fails and Chromium
// logs a violation in the console, even though Zod catches it and parses without compiling. jitless
// skips the probe; parsing behaves the same. Imported first in renderer.tsx, before any parsing.
import { z } from 'zod'

z.config({ jitless: true })
