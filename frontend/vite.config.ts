import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// base: '/' for FastAPI / Docker, '/tv-ending-generator/' for GitHub Pages (VITE_BASE_PATH)
export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: process.env.VITE_API_TARGET ?? 'http://127.0.0.1:8000', changeOrigin: true },
    },
  },
})
