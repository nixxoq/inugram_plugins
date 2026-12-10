import type { ResolvedParticleSpec } from './presets.js'

export interface ParticleAtlas {
  readonly shader: JavaObject
  readonly singleBitmap: JavaObject
}

let cachedStockAtlas: ParticleAtlas | null = null

function createShader(bitmap: JavaObject): JavaObject {
  const BitmapShader = inu.jvm.cls('android.graphics.BitmapShader')
  const TileMode = inu.jvm.cls('android.graphics.Shader$TileMode')
  const BuildVersion = inu.jvm.cls('android.os.Build$VERSION')

  const clamp = TileMode.getStaticField('CLAMP')
  const shaderCtor = BitmapShader.getDeclaredConstructor(
    '(Landroid/graphics/Bitmap;Landroid/graphics/Shader$TileMode;Landroid/graphics/Shader$TileMode;)V',
  )
  const shader = shaderCtor.newInstance(bitmap, clamp, clamp)

  const sdkInt = Number(BuildVersion.getStaticField('SDK_INT'))
  if (sdkInt >= 33) {
    // BitmapShader.FILTER_MODE_LINEAR = 2 (matches BatchParticlesDrawHelper.createBatchParticlesPaint)
    shader.call('setFilterMode(I)V', 2)
  }
  return shader
}

function buildStockAtlas(): ParticleAtlas {
  if (cachedStockAtlas) return cachedStockAtlas

  const SnowflakesEffect = inu.jvm.cls('org.telegram.ui.Components.SnowflakesEffect')
  const createParticlesBitmap = SnowflakesEffect.getDeclaredMethod(
    'createParticlesBitmap(Z)Landroid/graphics/Bitmap;',
  )

  const batchBitmap = createParticlesBitmap.invoke(null, true) as JavaObject
  const singleBitmap = createParticlesBitmap.invoke(null, false) as JavaObject
  cachedStockAtlas = {
    shader: createShader(batchBitmap),
    singleBitmap,
  }
  return cachedStockAtlas
}

function drawWhiteGlyphBitmap(symbol: string, withDot: boolean): JavaObject {
  const AndroidUtilities = inu.jvm.cls('org.telegram.messenger.AndroidUtilities')
  const dpMethod = AndroidUtilities.getDeclaredMethod('dp(F)I')
  const dp10 = Number(dpMethod.invoke(null, 10.0))

  const Bitmap = inu.jvm.cls('android.graphics.Bitmap')
  const BitmapConfig = inu.jvm.cls('android.graphics.Bitmap$Config')
  const Canvas = inu.jvm.cls('android.graphics.Canvas')
  const Paint = inu.jvm.cls('android.graphics.Paint')
  const PaintAlign = inu.jvm.cls('android.graphics.Paint$Align')
  const PaintCap = inu.jvm.cls('android.graphics.Paint$Cap')
  const PaintStyle = inu.jvm.cls('android.graphics.Paint$Style')
  const PorterDuffMode = inu.jvm.cls('android.graphics.PorterDuff$Mode')
  const PorterDuffXfermode = inu.jvm.cls('android.graphics.PorterDuffXfermode')
  const Rect = inu.jvm.cls('android.graphics.Rect')

  const width = withDot ? dp10 * 2 : dp10
  const argb8888 = BitmapConfig.getStaticField('ARGB_8888')
  const createBitmap = Bitmap.getDeclaredMethod(
    'createBitmap(IILandroid/graphics/Bitmap$Config;)Landroid/graphics/Bitmap;',
  )
  const bitmap = createBitmap.invoke(null, width, dp10, argb8888) as JavaObject

  const canvas = Canvas.getDeclaredConstructor('(Landroid/graphics/Bitmap;)V').newInstance(bitmap)
  const drawText = Canvas.getDeclaredMethod('drawText(Ljava/lang/String;FFLandroid/graphics/Paint;)V')

  const antiAlias = Number(Paint.getStaticField('ANTI_ALIAS_FLAG'))
  const subpixelText = Number(Paint.getStaticField('SUBPIXEL_TEXT_FLAG'))
  const textPaint = Paint.getDeclaredConstructor('(I)V').newInstance(antiAlias | subpixelText)
  textPaint.call('setColor(I)V', -1)
  textPaint.call('setTextAlign(Landroid/graphics/Paint$Align;)V', PaintAlign.getStaticField('CENTER'))

  const targetBox = dp10 * 0.86
  let textSize = dp10 * 0.82
  textPaint.call('setTextSize(F)V', textSize)

  const bounds = new Rect()
  const getTextBounds = Paint.getDeclaredMethod('getTextBounds(Ljava/lang/String;IILandroid/graphics/Rect;)V')
  const measureText = Paint.getDeclaredMethod('measureText(Ljava/lang/String;)F')

  getTextBounds.invoke(textPaint, symbol, 0, symbol.length, bounds)
  const measuredW = Number(measureText.invoke(textPaint, symbol))
  const boundsW = Number(bounds.call('width()I'))
  const boundsH = Number(bounds.call('height()I'))
  const maxDim = Math.max(measuredW, boundsW, boundsH)

  if (maxDim > targetBox && maxDim > 0) {
    textSize = textSize * (targetBox / maxDim)
    textPaint.call('setTextSize(F)V', textSize)
    getTextBounds.invoke(textPaint, symbol, 0, symbol.length, bounds)
  }

  let baselineY: number
  const isEmptyBounds = Boolean(bounds.call('isEmpty()Z'))
  if (isEmptyBounds) {
    const fm = textPaint.call('getFontMetrics()Landroid/graphics/Paint$FontMetrics;') as JavaObject
    const ascent = Number(fm.getField('ascent'))
    const descent = Number(fm.getField('descent'))
    baselineY = dp10 * 0.5 - (ascent + descent) * 0.5
  } else {
    const exactCenterY = Number(bounds.call('exactCenterY()F'))
    baselineY = dp10 * 0.5 - exactCenterY
  }

  drawText.invoke(canvas, symbol, dp10 * 0.5, baselineY, textPaint)

  // Convert any colored emoji or glyph pixels in the left cell into a crisp pure-white silhouette
  // while preserving anti-aliased alpha, so it matches snowflakes and tints cleanly by theme.
  const maskPaint = Paint.getDeclaredConstructor('(I)V').newInstance(antiAlias)
  maskPaint.call('setColor(I)V', -1)
  const srcIn = PorterDuffMode.getStaticField('SRC_IN')
  const xfermode = PorterDuffXfermode.getDeclaredConstructor('(Landroid/graphics/PorterDuff$Mode;)V').newInstance(srcIn)
  maskPaint.call('setXfermode(Landroid/graphics/Xfermode;)Landroid/graphics/Xfermode;', xfermode)
  const drawRect = Canvas.getDeclaredMethod('drawRect(FFFFLandroid/graphics/Paint;)V')
  drawRect.invoke(canvas, 0.0, 0.0, dp10 * 1.0, dp10 * 1.0, maskPaint)

  if (withDot) {
    const dotPaint = Paint.getDeclaredConstructor('(I)V').newInstance(antiAlias)
    const dotStroke = Number(dpMethod.invoke(null, 1.5))
    dotPaint.call('setStrokeWidth(F)V', dotStroke > 0 ? dotStroke : 1.5)
    dotPaint.call('setStrokeCap(Landroid/graphics/Paint$Cap;)V', PaintCap.getStaticField('ROUND'))
    dotPaint.call('setStyle(Landroid/graphics/Paint$Style;)V', PaintStyle.getStaticField('STROKE'))
    dotPaint.call('setColor(I)V', -1)

    const dotX = Number(dpMethod.invoke(null, 15.0))
    const dotY = Number(dpMethod.invoke(null, 5.0))
    const drawPoint = Canvas.getDeclaredMethod('drawPoint(FFLandroid/graphics/Paint;)V')
    drawPoint.invoke(canvas, dotX, dotY, dotPaint)
  }

  return bitmap
}

export function buildParticleAtlas(spec: ResolvedParticleSpec): ParticleAtlas {
  if (spec.kind === 'stock') {
    return buildStockAtlas()
  }

  const batchBitmap = drawWhiteGlyphBitmap(spec.symbol, true)
  const singleBitmap = drawWhiteGlyphBitmap(spec.symbol, false)
  return {
    shader: createShader(batchBitmap),
    singleBitmap,
  }
}
