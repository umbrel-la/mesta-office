import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    proxy: {
      '/api/booking': 'http://127.0.0.1:8001',
      '/api/chat': 'http://127.0.0.1:8002',
    },
  },
})
