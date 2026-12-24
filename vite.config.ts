import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import pkg from './package.json' with { type: 'json' }
export default defineConfig({
  plugins: [react()],
  define: { __VERSION__: JSON.stringify(pkg.version) },
  server: {
    // Keep the Vite defaults and block local runtime files from the dev server.
    fs: {
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem,key,p12,pfx,cer,der}',
        '.npmrc',
        '.yarnrc.yml',
        '**/.git/**',
        '**/.local/**',
        '**/*.sqlite*',
        '**/raw/**',
        '**/data/{homes,towers,references}.json',
      ],
    },
    proxy: { '/api': { target: 'http://127.0.0.1:4317', changeOrigin: false } },
  },
})
