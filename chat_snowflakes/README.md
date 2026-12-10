# Chat Snowflakes

Inugram plugin that enables Telegram's native GPU-batched falling snowflakes (`SnowflakesEffect`) in chats all year round.

## Features

- **Chat background snow** enabled by default, including patternless gradient wallpapers (`MotionBackgroundDrawable` without pattern).
- **Optional zones** in plugin settings: chat list `ActionBar` (snow only, without the holiday title hat) and side `DrawerProfileCell`.
- **Particle styles**: stock Telegram snowflake, Star (`✦`), Crystal (`❄`), Heart (`♥`), Lightning (`⚡`), or any **custom symbol / emoji** entered via prompt — keeping the native ambient spark dots.
- **Respects Power Saving mode** (`LiteMode.isPowerSaverApplied()`), while still working when animated chat wallpapers alone are disabled.
- **Zero per-frame JS overhead**: all drawing hooks compile to `inu.xposed.routine` bytecode running directly on the JVM thread.
- **Clean unload**: disabling the plugin or any zone toggle stops animation immediately without restarting the app.

## Grants

- `unsafe.xposed` — hooks `SizeNotifierFrameLayout`, `ActionBar`, and `DrawerProfileCell` draw paths.
- `unsafe.jvm` — constructs `SnowflakesEffect` and builds custom particle `BitmapShader` atlases.

## Development

```bash
pnpm --filter chat-snowflakes run check
pnpm --filter chat-snowflakes run typecheck
pnpm --filter chat-snowflakes run test
pnpm --filter chat-snowflakes run build
pnpm --filter chat-snowflakes run verify
pnpm --filter chat-snowflakes run push
```
