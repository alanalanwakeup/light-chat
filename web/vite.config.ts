import { loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig(({ mode }) => {
  const port = loadEnv(mode, '.', 'LIGHTCHAT_').LIGHTCHAT_GATE_PORT
  const target = 'http://127.0.0.1:' + port
  const proxy = port ? {
    '^/reset_pwd$': { target },
    '^/user_register$': { target },
    '^/user_login$': { target },
    '^/get_varifycode$': { target },
    '/ws/': { target, ws: true },
  } : undefined
  return {
    server: { proxy },
    preview: { proxy },
    plugins: [react()],
    test: {
      environment: 'jsdom',
      setupFiles: './src/setupTests.ts',
      maxWorkers: 2,
    },
  }
})
