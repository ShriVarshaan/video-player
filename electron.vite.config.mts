import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const alias = { '@shared': resolve(import.meta.dirname, 'src/shared') }

export default defineConfig({
  main: {
    resolve: { alias },
    define: { __DATA_FOLDER__: JSON.stringify(process.env['VP_DATA_FOLDER'] ?? 'video-player') },
    build: {
      rolldownOptions: { external: ['node:sqlite', 'koffi', 'electron-updater'] }
    }
  },
  preload: {
    resolve: { alias },
    build: {
      // Sandboxed preloads can't load ES modules.
      rolldownOptions: { output: { format: 'cjs' } }
    }
  },
  renderer: {
    resolve: { alias },
    plugins: [react()],
    // Not Vite's default 5173: Windows (Hyper-V/WSL) often reserves 5141–5340 at boot,
    // which fails with EACCES. See `netsh interface ipv4 show excludedportrange protocol=tcp`.
    server: { port: 5400 },
    build: {
      // The app window, the player's overlay window and the phone page.
      rolldownOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/renderer/index.html'),
          overlay: resolve(import.meta.dirname, 'src/renderer/overlay.html'),
          // The phone page, served to the iPhone by the streaming server (never loaded in Electron).
          phone: resolve(import.meta.dirname, 'src/renderer/phone.html')
        }
      }
    }
  }
})
