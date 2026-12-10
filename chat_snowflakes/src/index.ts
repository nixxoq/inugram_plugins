import { installSnowflakesHooks, type SnowflakesController } from './hooks.js'
import { createSettingsPage, createSettingsStore } from './settings.js'

const store = createSettingsStore(localStorage)
let controller: SnowflakesController | null = null

try {
  controller = installSnowflakesHooks(store.get())
} catch (err) {
  console.error('[ChatSnowflakes] Failed to initialize hooks:', err)
}

const settingsPage = createSettingsPage(store, (next) => {
  controller?.syncSettings(next)
})
inu.registerSettings(settingsPage)

inu.onUnload(() => {
  controller?.dispose()
  controller = null
})
