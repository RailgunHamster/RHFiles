package com.railgunhamster.rhfiles

import android.os.*
import org.json.JSONObject

internal class CordisAutomation : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("automation.status") { _, _ ->
      onUi{NativeAutomation.status(this)}
    }
    m.action("automation.enable") { _, args ->
      onUi{NativeAutomation.setEnabled(this,args.getBoolean("enabled"))}
    }
    m.action("automation.qa.localClock") { command, args ->
      onUi{NativeAutomation.dispatch(this,command,args)}
    }
    m.action("automation.receipt") { _, args ->
      check(NativeAutomation.enabled(this)){"请先开启 ADB 自动化"};RhVideoCloseReceipts.read(args)?:JSONObject.NULL
    }
    m.action("automation.ui.list","automation.ui.invoke","automation.ui.set","automation.ui.scroll","automation.back","automation.media.state","automation.media.control","automation.grid.state","automation.grid.control") { command, args ->
      onUi{NativeAutomation.dispatch(this,command,args)}
    }
  }
}
