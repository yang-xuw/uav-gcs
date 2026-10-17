import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // PX4 parameter metadata is a generated, lazily loaded data asset (~1.75 MB).
    chunkSizeWarningLimit: 1800,
  },
})
