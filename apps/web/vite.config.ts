import { HUB_PORT } from '@machinefish/protocol'
import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  // The compiler keeps what didn't change from rendering again: machines report every 2 s, a reply grows 10 times a second.
  plugins: [react(), babel({ presets: [reactCompilerPreset()] })],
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
