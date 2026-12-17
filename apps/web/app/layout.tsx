import { GeistSans } from 'geist/font/sans'
import { GeistMono } from 'geist/font/mono'
import '../../../packages/ui/src/tokens.css'
import '../../../packages/editors/src/editors.css'
export const metadata = { title: 'DevDrive' }
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    // Browser extensions can add inline CSS variables before hydration.
    <html suppressHydrationWarning lang="en" className={GeistSans.variable + ' ' + GeistMono.variable}>
      <body>{children}</body>
    </html>
  )
}
