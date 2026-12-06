import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read=file=>fs.readFileSync(new URL('../../'+file,import.meta.url),'utf8').replace(/\r\n/g,'\n');
const grid=read('android/managed/ui-rhvideo-grid/RhVideoGridActivityDelegate.kt');
test('native media palette is scoped to playback activities rather than changing the file browser theme',()=>{
  const manifest=read('android/manifest/AndroidManifest.xml'),theme=read('android/gradle/app/src/main/res/values/rhvideo_media_theme.xml'),chrome=read('android/managed/rhvideo/RhVideoMediaChrome.kt');
  const activities=[...manifest.matchAll(/<activity\b[^>]+>/g)].map(match=>match[0]);
  assert.deepEqual(activities.filter(tag=>tag.includes('@style/Theme.RHFiles.MediaViewer')).map(tag=>tag.match(/android:name="([^"]+)"/)[1]).sort(),['.PlaybackActivity','.RhVideoGridActivity']);
  assert.match(theme,/parent="Theme.MaterialComponents.NoActionBar"/);
  assert.doesNotMatch(chrome,/ExoPlayer|RhVideoClient|setDefaultNightMode|setLocalNightMode|SharedPreferences/,'The presentation helper must not become a playback or settings owner');
});
test('readout preview never commits a new command or overwrites a held guarded gesture',()=>{
  const changed=grid.slice(grid.indexOf('override fun onProgressChanged('),grid.indexOf('override fun onStartTrackingTouch('));assert.match(changed,/if\s*\(user\)\s*paintReadout\(command,\s*v\)/);assert.doesNotMatch(changed,/control\(|guarded\(/);
  assert.match(grid,/if\s*\(command !in dragging\)\s*\{\s*sliders\[command\]\?\.progress\s*=\s*value\s*[\n;]\s*paintReadout\(command\)\s*\}/);
  assert.match(grid,/onStartTrackingTouch[^}]*gesture\s*=\s*guarded\(/);
  assert.match(grid,/onStopTrackingTouch[^]*?control\(\s*request\.put\(\s*"value"/);
  assert.match(grid,/sliders\["seekRatio"\]\?\.isEnabled\s*=\s*p\.duration\s*>\s*0/);
});
