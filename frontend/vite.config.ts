import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// 开发期 /api 代理到本机 FastAPI；生产构建产物由后端静态托管
export default defineConfig({
  plugins: [react()],
  // /sample 受控样本由专门脚本打包到 frontend/sample，并由 Vite 原样复制进 dist
  publicDir: 'sample-public',
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8000',
    },
  },
  build: {
    outDir: 'dist',
  },
})
