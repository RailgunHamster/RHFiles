package com.railgunhamster.rhfiles

import android.os.*

internal class CordisPdf : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("pdf.open") { _, args ->
      pdfReads.open(args.getString("path"))
    }
    m.action("pdf.read") { _, args ->
      pdfReads.read(args.getString("id"),args.getLong("offset"),args.getInt("length"))
    }
    m.action("pdf.close") { _, args ->
      pdfReads.release(args.getString("id"))
    }
  }
}
