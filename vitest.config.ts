import { fileURLToPath } from 'node:url'
import { defineConfig, defineProject, mergeConfig } from 'vitest/config'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import viteConfig from './vite.config'

const root = fileURLToPath(new URL('./', import.meta.url))
const migrations = await readD1Migrations(fileURLToPath(new URL('./migrations', import.meta.url)))

export default defineConfig({
  test: {
    projects: [
      // Components, stores, models and the API client, in a simulated browser with fetch stubbed
      mergeConfig(
        viteConfig({ mode: 'test', command: 'serve' }),
        defineProject({
          test: {
            name: 'unit',
            environment: 'jsdom',
            root,
            include: ['src/**/__tests__/*.spec.ts'],
          },
        }),
      ),
      // The Worker API against a real D1 database, inside the Workers runtime
      defineProject({
        plugins: [
          cloudflareTest({
            wrangler: { configPath: fileURLToPath(new URL('./wrangler.jsonc', import.meta.url)) },
            // Workers AI only runs on Cloudflare, so without this every test run would sign in to
            // Cloudflare. The tests replace the model call instead (worker/roadmapSuggest.ts).
            remoteBindings: false,
            miniflare: {
              bindings: {
                TEST_MIGRATIONS: migrations,
                // Stand-ins for the secrets; the tests replace fetch, so nothing reaches Google
                GOOGLE_CLIENT_ID: 'test-client-id',
                GOOGLE_CLIENT_SECRET: 'test-client-secret',
                // For reset links; the tests replace mailer.send, so no email is sent
                APP_ORIGIN: 'https://pam.example',
                EMAIL_FROM: 'pam@pam.example',
                // The Telegram bot; the tests replace fetch with a fake Bot API, so nothing reaches Telegram
                TELEGRAM_BOT_TOKEN: '123456:test-bot-token',
                TELEGRAM_WEBHOOK_SECRET: 'test-webhook-secret',
                TELEGRAM_BOT_USERNAME: 'PamTestBot',
              },
            },
          }),
        ],
        test: {
          name: 'integration',
          root,
          include: ['worker/__tests__/*.spec.ts'],
          setupFiles: ['./worker/__tests__/setup.ts'],
        },
      }),
    ],
  },
})
