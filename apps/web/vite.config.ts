import { HUB_PORT } from '@machinefish/protocol'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/client': { target: `ws://127.0.0.1:${HUB_PORT}`, ws: true } } },
})
