import { defineConfig } from '@inugram/cli'

export default defineConfig({
  outDir: 'dist',
  plugins: {
    chat_snowflakes: {
      entry: 'src/index.ts',
      manifest: {
        id: 'net.nixxo.chat_snowflakes',
        name: 'Chat Snowflakes',
        author: '@nixxoq',
        version: '0.1.0',
        description: {
          en: 'Enables native falling snowflakes in Telegram chats, with optional ActionBar/Drawer snow, style presets, and custom symbols (e.g. ⚡).',
          ru: 'Включает нативные падающие снежинки в чатах Telegram, с опциональным снегом в шапке и боковом меню, выбором стиля и своим символом (например, ⚡).',
        },
        icon: 'inu://star',
        grants: [
          'unsafe.xposed',
          'unsafe.jvm',
        ],
      },
    },
  },
})
