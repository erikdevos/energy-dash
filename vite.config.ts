import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// De API (prijzen, PVGIS, Chargee) draait als aparte Node-server op poort 5174.
// In de demo-modus (`--mode demo`) is er geen server: src/demo levert verzonnen data in de browser.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  // Relatief, zodat de demo op elk pad werkt (github.io/<repo>/ of een eigen domein).
  base: mode === 'demo' ? './' : '/',
  define: {
    __DEMO__: JSON.stringify(mode === 'demo'),
  },
  server: {
    // Vaste poort: draait het dashboard al, dan liever een duidelijke fout dan stil uitwijken naar een andere poort.
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': `http://127.0.0.1:${process.env.API_PORT ?? 5174}`,
    },
  },
}))
