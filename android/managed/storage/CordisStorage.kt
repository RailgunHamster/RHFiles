package com.railgunhamster.rhfiles

import android.content.Intent
import android.os.*
import android.provider.DocumentsContract

internal class CordisStorage : ManagedFeature {
  override fun MainActivity.register(m: FeatureModules.Module) {
    m.action("roots") { _, _ ->
      storage.roots()
    }
    m.action("tree.forget") { _, args ->
      val uri=storage.docUri(args.getString("path"));val tree=DocumentsContract.getTreeDocumentId(uri)
      contentResolver.persistedUriPermissions.filter{DocumentsContract.isTreeUri(it.uri) && it.uri.authority==uri.authority && DocumentsContract.getTreeDocumentId(it.uri)==tree}.forEach{
        contentResolver.releasePersistableUriPermission(it.uri,(if(it.isReadPermission)Intent.FLAG_GRANT_READ_URI_PERMISSION else 0) or (if(it.isWritePermission)Intent.FLAG_GRANT_WRITE_URI_PERMISSION else 0))
      };true
    }
    m.deferred("tree.pick","document.pick") { command, _, reply -> pick(command=="tree.pick",reply) }
  }
}
