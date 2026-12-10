import { buildParticleAtlas } from './bitmap.js'
import { resolveParticleSpec } from './presets.js'
import type { SnowflakesSettings } from './settings.js'

export interface SnowflakesController {
  syncSettings(settings: SnowflakesSettings): void
  dispose: Disposer
}

export function installSnowflakesHooks(initial: SnowflakesSettings): SnowflakesController {
  const AtomicBoolean = inu.jvm.cls('java.util.concurrent.atomic.AtomicBoolean')
  const AtomicReference = inu.jvm.cls('java.util.concurrent.atomic.AtomicReference')
  const WeakHashMap = inu.jvm.cls('java.util.WeakHashMap')
  const Handler = inu.jvm.cls('android.os.Handler')
  const Looper = inu.jvm.cls('android.os.Looper')

  const SizeNotifierFrameLayout = inu.jvm.cls('org.telegram.ui.Components.SizeNotifierFrameLayout')
  const BackgroundView = inu.jvm.cls('org.telegram.ui.Components.SizeNotifierFrameLayout$BackgroundView')
  const ActionBar = inu.jvm.cls('org.telegram.ui.ActionBar.ActionBar')
  const DrawerProfileCell = inu.jvm.cls('desu.inugram.ui.drawer.DrawerProfileCell')
  const SnowflakesEffect: any = inu.jvm.cls('org.telegram.ui.Components.SnowflakesEffect')
  const LiteMode: any = inu.jvm.cls('org.telegram.messenger.LiteMode')
  const Theme = inu.jvm.cls('org.telegram.ui.ActionBar.Theme')

  const FLAG_CHAT_BACKGROUND: number = 32
  const KEY_CHATS_MENU_ITEM_ICON: number = Number(Theme.getStaticField('key_chats_menuItemIcon'))

  const chatEnabledRef: any = new AtomicBoolean(initial.chat)
  const headerEnabledRef: any = new AtomicBoolean(initial.header)
  const drawerEnabledRef: any = new AtomicBoolean(initial.drawer)
  const shaderRef: any = new AtomicReference(null)
  const singleBitmapRef: any = new AtomicReference(null)

  const chatEffects: any = new WeakHashMap()
  const headerEffects: any = new WeakHashMap()
  const drawerEffects: any = new WeakHashMap()

  const mainHandler = new Handler(Looper.callStatic('getMainLooper'))

  const applyAtlas = (settings: SnowflakesSettings): void => {
    const spec = resolveParticleSpec(settings.style, settings.customSymbol)
    const atlas = buildParticleAtlas(spec)
    shaderRef.call('set', atlas.shader)
    singleBitmapRef.call('set', atlas.singleBitmap)
  }

  applyAtlas(initial)

  const invalidateTrackedViews = inu.jvm.routine(() => {
    for (const view of chatEffects.keySet()) {
      if (view !== null) view.invalidate()
    }
    for (const view of headerEffects.keySet()) {
      if (view !== null) view.invalidate()
    }
    for (const view of drawerEffects.keySet()) {
      if (view !== null) view.invalidate()
    }
  })

  const clearTrackedViews = inu.jvm.routine(() => {
    for (const view of chatEffects.keySet()) {
      if (view !== null) view.invalidate()
    }
    for (const view of headerEffects.keySet()) {
      if (view !== null) view.invalidate()
    }
    for (const view of drawerEffects.keySet()) {
      if (view !== null) view.invalidate()
    }
    chatEffects.clear()
    headerEffects.clear()
    drawerEffects.clear()
  })

  const disposers: Disposer[] = []

  // 1. Suppress stock checkSnowflake when chat snow is active (avoids double-draw on Jan 1st)
  const checkSnowflakeMethod = SizeNotifierFrameLayout.getDeclaredMethod(
    'checkSnowflake(Landroid/graphics/Canvas;)V',
  )
  disposers.push(
    inu.xposed.hookMethod(checkSnowflakeMethod, {
      before: inu.xposed.routine((ctx) => {
        if (chatEnabledRef.get()) {
          ctx.setReturnValue(null)
        }
      }),
    }),
  )

  // 2. Chat background snow on ALL wallpapers (including patternless MotionBackgroundDrawable)
  const bgOnDrawMethod = BackgroundView.getDeclaredMethod('onDraw(Landroid/graphics/Canvas;)V')
  disposers.push(
    inu.xposed.hookMethod(bgOnDrawMethod, {
      after: inu.xposed.routine((ctx) => {
        const view = ctx.thisObject
        if (view === null) return

        if (!chatEnabledRef.get()) {
          chatEffects.remove(view)
          return
        }

        const owner = view.this$0
        if (owner === null || owner.backgroundDrawable === null || owner.skipBackgroundDrawing) return
        if (LiteMode.isPowerSaverApplied()) return

        const canvas = ctx.args[0]
        if (canvas === null) return

        if (view.getLayerType() !== 0) {
          view.setLayerType(0, null)
        }

        let effect = chatEffects.get(view)
        if (effect === null) {
          effect = new SnowflakesEffect(1)
          effect.setForcedColor(-1)
          chatEffects.put(view, effect)
        }

        const paint = effect.batchParticlesPaint
        if (paint !== null) {
          const shader = shaderRef.get()
          if (shader !== null && paint.getShader() !== shader) {
            paint.setShader(shader)
          }
        } else {
          const bmp = singleBitmapRef.get()
          if (bmp !== null && effect.particleBitmap !== bmp) {
            effect.particleBitmap = bmp
          }
        }

        const prevLiteValue = LiteMode.value
        const needLiteBit = (prevLiteValue & FLAG_CHAT_BACKGROUND) === 0
        if (needLiteBit) {
          LiteMode.value = prevLiteValue | FLAG_CHAT_BACKGROUND
        }
        try {
          const bottomClip = owner.bottomClip
          if (bottomClip !== 0) {
            canvas.save()
            canvas.clipRect(0, 0, view.getMeasuredWidth(), view.getMeasuredHeight() - bottomClip)
            effect.onDraw(view, canvas)
            canvas.restore()
          } else {
            effect.onDraw(view, canvas)
          }
        } finally {
          if (needLiteBit) {
            LiteMode.value = prevLiteValue
          }
        }
      }),
    }),
  )

  // 3. Optional ActionBar snow (dialogs header only, no holiday title icon)
  const actionBarDispatchDraw = ActionBar.getDeclaredMethod('dispatchDraw(Landroid/graphics/Canvas;)V')
  disposers.push(
    inu.xposed.hookMethod(actionBarDispatchDraw, {
      after: inu.xposed.routine((ctx) => {
        const bar = ctx.thisObject
        if (bar === null) return

        if (!headerEnabledRef.get()) {
          headerEffects.remove(bar)
          return
        }

        if (!bar.supportsHolidayImage || bar.titleOverlayShown) return
        if (LiteMode.isPowerSaverApplied()) return

        const canvas = ctx.args[0]
        if (canvas === null) return

        let effect = headerEffects.get(bar)
        if (effect === null) {
          effect = new SnowflakesEffect(0)
          headerEffects.put(bar, effect)
        }

        const paint = effect.batchParticlesPaint
        if (paint !== null) {
          const shader = shaderRef.get()
          if (shader !== null && paint.getShader() !== shader) {
            paint.setShader(shader)
          }
        } else {
          const bmp = singleBitmapRef.get()
          if (bmp !== null && effect.particleBitmap !== bmp) {
            effect.particleBitmap = bmp
          }
        }

        const prevLiteValue = LiteMode.value
        const needLiteBit = (prevLiteValue & FLAG_CHAT_BACKGROUND) === 0
        if (needLiteBit) {
          LiteMode.value = prevLiteValue | FLAG_CHAT_BACKGROUND
        }
        try {
          effect.onDraw(bar, canvas)
        } finally {
          if (needLiteBit) {
            LiteMode.value = prevLiteValue
          }
        }
      }),
    }),
  )

  // 4. Optional Drawer profile header snow
  const drawerOnDraw = DrawerProfileCell.getDeclaredMethod('onDraw(Landroid/graphics/Canvas;)V')
  disposers.push(
    inu.xposed.hookMethod(drawerOnDraw, {
      after: inu.xposed.routine((ctx) => {
        const cell = ctx.thisObject
        if (cell === null) return

        if (!drawerEnabledRef.get()) {
          drawerEffects.remove(cell)
          return
        }

        if (LiteMode.isPowerSaverApplied()) return

        const canvas = ctx.args[0]
        if (canvas === null) return

        const stockEffect = cell.snowflakesEffect
        let effect = stockEffect
        const usingStock = stockEffect !== null
        if (!usingStock) {
          effect = drawerEffects.get(cell)
          if (effect === null) {
            effect = new SnowflakesEffect(0)
            effect.setColorKey(KEY_CHATS_MENU_ITEM_ICON)
            drawerEffects.put(cell, effect)
          }
        }

        const paint = effect.batchParticlesPaint
        if (paint !== null) {
          const shader = shaderRef.get()
          if (shader !== null && paint.getShader() !== shader) {
            paint.setShader(shader)
          }
        } else {
          const bmp = singleBitmapRef.get()
          if (bmp !== null && effect.particleBitmap !== bmp) {
            effect.particleBitmap = bmp
          }
        }

        if (!usingStock) {
          const prevLiteValue = LiteMode.value
          const needLiteBit = (prevLiteValue & FLAG_CHAT_BACKGROUND) === 0
          if (needLiteBit) {
            LiteMode.value = prevLiteValue | FLAG_CHAT_BACKGROUND
          }
          try {
            effect.onDraw(cell, canvas)
          } finally {
            if (needLiteBit) {
              LiteMode.value = prevLiteValue
            }
          }
        }
      }),
    }),
  )

  const invalidateCurrentFragment = (): void => {
    try {
      const frag = inu.android.getCurrentFragment()
      if (!frag) return
      const cv = frag.call('getFragmentView') as JavaObject | null
      if (!cv) return
      cv.call('postInvalidate')
      try {
        const bg = cv.getField('backgroundView') as JavaObject | null
        if (bg) bg.call('postInvalidate')
      } catch {
        // Current fragment view is not a SizeNotifierFrameLayout
      }
    } catch {
      // No active fragment yet
    }
  }

  let lastStyleKey = `${initial.style}:${initial.customSymbol}`

  const syncSettings = (settings: SnowflakesSettings): void => {
    chatEnabledRef.call('set', settings.chat)
    headerEnabledRef.call('set', settings.header)
    drawerEnabledRef.call('set', settings.drawer)

    const styleKey = `${settings.style}:${settings.customSymbol}`
    if (styleKey !== lastStyleKey) {
      applyAtlas(settings)
      lastStyleKey = styleKey
    }

    mainHandler.call('post', invalidateTrackedViews)
    invalidateCurrentFragment()
  }

  invalidateCurrentFragment()

  let disposed = false
  const dispose = (() => {
    if (disposed) return
    disposed = true

    chatEnabledRef.call('set', false)
    headerEnabledRef.call('set', false)
    drawerEnabledRef.call('set', false)

    for (const off of disposers) {
      try {
        off()
      } catch (err) {
        console.error('[ChatSnowflakes] Failed to dispose hook:', err)
      }
    }

    try {
      mainHandler.call('post', clearTrackedViews)
    } catch {
      // Ignore if engine is already tearing down
    }
  }) as Disposer

  dispose[Symbol.dispose] = () => {
    dispose()
  }

  return { syncSettings, dispose }
}
