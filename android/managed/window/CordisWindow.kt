package com.railgunhamster.rhfiles

import android.os.*

internal class CordisWindow : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("panes.touch") { _, args ->
      paneTouch.enabled=args.optBoolean("enabled");true
    }
    m.action("window.layout") { _, _ ->
      onUi{adaptiveWindow.current()}
    }
    m.action("window.fullscreen") { _, args ->
      setSystemFullscreen(args.optBoolean("enabled"));true
    }
    m.action("theme") { _, args ->
      setSystemTheme(args.optBoolean("dark"));true
    }
  }
}
