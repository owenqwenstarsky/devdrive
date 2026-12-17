import './jitless'
import { createRoot } from 'react-dom/client'
import App from '../../../packages/features/src/App'
import '../../../packages/ui/src/tokens.css'
import '../../../packages/editors/src/editors.css'
import './fonts.css'
createRoot(document.getElementById('root')!).render(<App />)
