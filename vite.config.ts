import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/socket.io': {
        target: process.env.VITE_BACKEND_URL || 'http://localhost:3101',
        ws: true,
      },
      '/media': {
        target: process.env.VITE_BACKEND_URL || 'http://localhost:3101',
      }
    }
  }
})
