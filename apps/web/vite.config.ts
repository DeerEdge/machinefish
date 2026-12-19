import { HUB_PORT } from '@machinefish/protocol'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  // The desktop window loads 127.0.0.1:5173; "localhost" can resolve to ::1 only.
  server: {
    host: '127.0.0.1',
    strictPort: true,
    proxy: {
      '/client': { target: `ws://127.0.0.1:${HUB_PORT}`, ws: true },
      '/network': { target: `ws://127.0.0.1:${HUB_PORT}`, ws: true },
    },
  },
})
