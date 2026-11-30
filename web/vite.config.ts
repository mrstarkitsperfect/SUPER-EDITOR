import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const api = process.env.STYLECUT_API ?? 'http://localhost:8787'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { '/api': api, '/files': api },
    fs: { allow: ['..'] },
  },
})
