// Worker process entry (pnpm worker): runs the job loop until SIGTERM.
import { run } from './jobs'
await run()
