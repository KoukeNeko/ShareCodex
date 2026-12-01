import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => {
  const migrations = await readD1Migrations('migrations')
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.toml' },
        miniflare: { bindings: { TEST_MIGRATIONS: migrations, ADMIN_PASSWORD: 'test-admin-password', PUBLIC_URL: 'https://scx.example' } },
      }),
    ],
    test: { setupFiles: ['./test/setup.ts'] },
  }
})
