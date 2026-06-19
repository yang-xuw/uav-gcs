import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) {
            return
          }

          if (id.includes('react-leaflet') || id.includes('/leaflet/')) {
            return 'leaflet'
          }

          if (id.includes('/uplot/')) {
            return 'plot'
          }

          if (id.includes('@tauri-apps/')) {
            return 'tauri'
          }
        },
      },
    },
  },
})
