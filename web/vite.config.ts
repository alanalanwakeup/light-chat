import { loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig(({ mode }) => {
  const { LIGHTCHAT_GATE_PORT: port, LIGHTCHAT_FILE_PORT: filePort } = loadEnv(mode, '.', 'LIGHTCHAT_')
  const target = 'http://127.0.0.1:' + port
  const proxy = port ? {
    ...(filePort && {
      '^/file/download/chunk\\?file_id=[0-9a-f-]{36}&offset=[0-9]+$': { target: 'http://127.0.0.1:' + filePort },
      '^/file/upload/init$': { target: 'http://127.0.0.1:' + filePort },
      '^/file/upload/chunk$': { target: 'http://127.0.0.1:' + filePort },
      '^/avatar/upload$': { target: 'http://127.0.0.1:' + filePort },
      '^/media/get\\?file_id=avatar_[0-9a-f_]+$': { target: 'http://127.0.0.1:' + filePort },
    }),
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
