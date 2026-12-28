#!/bin/bash
# Run on an uninstalled source snapshot. No automation bridge is shipped.
set -euo pipefail
cd "$(dirname "$0")/../.."
case "$PWD" in */RHFiles-workspace.*) ;; *) echo "Use a disposable RHFiles-workspace.XXXXXXXX tree" >&2; exit 1;; esac
export RHFILES_TEST_PROFILE_ROOT="$(mktemp -d "$PWD/profile.XXXXXXXX")"
export RHFILES_TEST_DESKTOP_ID=workspace-synthetic
export RHFILES_AUTORUN_TESTS=0
export TEMP="$RHFILES_TEST_PROFILE_ROOT"
mkdir -p "$TEMP/Workspace/A-示例目录" src-tauri/cordis-seeds/macos
for n in {001..329}; do printf "Row %s" "$n" > "$TEMP/Workspace/Row $n.txt"; done
cp src/js/test-harness.js "$TEMP/harness.js"
cp src-tauri/src/lib.rs "$TEMP/lib.rs"
cp crates/rhfiles-ui-host/src/platform/workspace.m "$TEMP/workspace.m"
cp src/index.html "$TEMP/index.html"
pid=""
cleanup() {
  cp "$TEMP/harness.js" src/js/test-harness.js
  cp "$TEMP/lib.rs" src-tauri/src/lib.rs
  cp "$TEMP/workspace.m" crates/rhfiles-ui-host/src/platform/workspace.m
  cp "$TEMP/index.html" src/index.html
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
}
trap cleanup EXIT
test "$(stat -f %z src-tauri/icons/icon.icns)" -gt 8 || { echo "Missing macOS app icon representations"; exit 1; }
# This script runs only in the disposable source snapshot above. No activation,
# no status item, no normal user profile and no GUI panic reporter.
python3 - <<'PY'
from pathlib import Path
lib=Path('src-tauri/src/lib.rs')
code=lib.read_text()
for old,new in [
    ('pub fn run() {','''pub fn run() {
    std::panic::set_hook(Box::new(|error|{
        eprintln!("Hidden workspace test failed: {error}");
        std::process::exit(85);
    }));'''),
    ('if background_start { window.visible = false; window.focus = false; }','window.visible=false; window.focus=false;'),
    ('tray::install(app)?;', 'let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);'),
    ('let _ = window::restore_saved_window_geometry(&main_window);','''
        main_window.with_webview(|webview| {
            unsafe extern "C" {fn qa_schedule_while_hidden(v:*mut std::ffi::c_void);}
            unsafe {qa_schedule_while_hidden(webview.inner().cast());}
        })?;
    '''),
    ('let _ = crate::window::ensure_window_visible(&main_window);','let _ = main_window;'),
    ('tauri::RunEvent::Reopen { .. } => { let _ = tray::show_main_window(app); }','tauri::RunEvent::Reopen { .. } => {}'),
    ('tauri::RunEvent::Exit =>','tauri::RunEvent::Ready => eprintln!("Hidden application ready"), tauri::RunEvent::Exit =>')
]:
    assert code.count(old)==1,old
    code=code.replace(old,new)
lib.write_text(code)
with open('crates/rhfiles-ui-host/src/platform/workspace.m','a') as f:
    f.write('''
#import <WebKit/WebKit.h>
// Record real AppKit geometry, including the controls outside the web page.
// Only linked into the disposable hidden test. Never activate a window.
static void qa_check_header(WKWebView *web, int attempts) {
    NSWindow *window=web.window;
    NSView *content=window.contentView;
    RHFilesWorkspaceView *metal=nil;
    for(NSView *v in content.subviews)
        if([v isKindOfClass:RHFilesWorkspaceView.class] && !v.hidden) metal=(RHFilesWorkspaceView *)v;
    if(!window || !metal) {
        if(attempts<=0) { NSLog(@"RH_HEADER missing visible workspace layer"); exit(86); }
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW,100*NSEC_PER_MSEC),dispatch_get_main_queue(), ^{
            qa_check_header(web,attempts-1);
        });
        return;
    }
    NSRect input=[content convertRect:web.bounds fromView:web];
    NSRect paint=[content convertRect:metal.bounds fromView:metal];
    NSRect layout=[content convertRect:window.contentLayoutRect fromView:nil];
    BOOL ok=!window.visible && !NSIsEmptyRect(paint) && NSEqualRects(input,paint)
        && NSContainsRect(layout,paint);
    NSLog(@"RH_HEADER input=%@ paint=%@ layout=%@ scale=%g",
          NSStringFromRect(input),NSStringFromRect(paint),NSStringFromRect(layout),window.backingScaleFactor);
    for(NSUInteger i=0;i<3;i++) {
        NSButton *button=[window standardWindowButton:i];
        if(!button || button.hidden) { ok=NO; continue; }
        NSRect box=[content convertRect:button.bounds fromView:button];
        NSLog(@"RH_HEADER button=%lu rect=%@",(unsigned long)i,NSStringFromRect(box));
        ok=ok && !NSIsEmptyRect(box) && !NSIntersectsRect(box,paint);
    }
    if(!ok) { NSLog(@"RH_HEADER FAIL"); exit(86); }
    NSLog(@"RH_HEADER PASS");
}
void qa_schedule_while_hidden(void *v) {
    WKWebView *web=(__bridge WKWebView *)v;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW,500*NSEC_PER_MSEC),dispatch_get_main_queue(), ^{
        qa_check_header(web,200);
    });
    if (@available(macOS 14.0,*)) {
        web.configuration.preferences.inactiveSchedulingPolicy=WKInactiveSchedulingPolicyNone;
    }
}
''')
# WKWebView normally suspends animation delivery to invisible windows.
index=Path('src/index.html')
index.write_text(index.read_text().replace('<head>', '''<head><script>
Object.defineProperty(document, "hidden", {get:()=>false});
Object.defineProperty(document, "visibilityState", {get:()=>"visible"});
window.requestAnimationFrame = f => setTimeout(()=>f(performance.now()),16);
window.cancelAnimationFrame = id => clearTimeout(id);
</script>''',1))
PY
printf '\n;\n' >> src/js/test-harness.js
cat scripts/testing/workspace-driver.js >> src/js/test-harness.js
cat >> src/js/test-harness.js <<'ENDTEST'
;(async function(){
  const report=value=>window.__TAURI_INTERNALS__.invoke('write_test_results',{results:JSON.stringify(value)});
  const run=async()=>{
    try{
      await report({phase:'loading'});
      const p=await call('get_instance_profile',{});
      const prefix=p.dataDirectory.match(/^(.+\/RHFiles-workspace\.\w+\/profile\.\w+)(?:\/|$)/);
      if(!prefix||!p.webviewDirectory.startsWith(prefix[1]+'/'))throw Error('Unsafe workspace test profile');
      await report({phase:'profile'});
      const progress=setInterval(()=>report({phase:'running',state:window.RHWorkspace?.state()}),4000);
      const value=await Promise.race([testNativeWorkspace(prefix[1]+'/Workspace'),
        new Promise(resolve=>setTimeout(()=>resolve({pass:false,error:'timeout',state:window.RHWorkspace?.state()}),95000))]);
      clearInterval(progress);
      await report(value);
    }catch(e){await report({pass:false,error:String(e)});}
  };
  setTimeout(run,200);
})();
ENDTEST
cargo build --offline --locked -p rhfiles-ui-files -p rhfiles-ui-desktop -p rhfiles-ui-panels -p rhfiles-tauri > mac-test-build.log 2>&1 || { tail -30 mac-test-build.log;exit 1; }
app="$TEMP/Workspace Test.app/Contents"
mkdir -p "$app/MacOS" "$app/Resources/cordis"
cp "${CARGO_TARGET_DIR:-target}"/debug/librhfiles_*.dylib "$app/Resources/cordis/"
cp "${CARGO_TARGET_DIR:-target}"/debug/rhfiles "$app/MacOS/"
cat > "$app/Info.plist" <<'ENDPLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>RHFiles Workspace Test</string>
<key>CFBundleExecutable</key><string>rhfiles</string>
<key>CFBundleIdentifier</key><string>com.rhfiles.qa.workspace</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
ENDPLIST
"$app/MacOS/rhfiles" >"$TEMP/session.log" 2>&1 &
pid=$!
echo "Test $TEMP"
for ((i=0;i<145;i++));do
  if [[ -s "$TEMP/rhfiles-test-results.json" ]] && grep -q '"pass":' "$TEMP/rhfiles-test-results.json";then
    cp "$TEMP/rhfiles-test-results.json" mac-results.json
    cat mac-results.json
    grep -q '"pass":true' mac-results.json || exit 1
    grep 'RH_HEADER' "$TEMP/session.log"
    grep -q 'RH_HEADER PASS' "$TEMP/session.log" || exit 1
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
tail -13 "$TEMP/session.log"
exit 1
