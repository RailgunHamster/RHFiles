//! AVFoundation presentation for the canonical RHVideo document. Only URLs from
//! Session::asset reach this boundary. All Cocoa work runs on the WebView thread.
use super::*;
use std::ffi::{c_char, c_void, CStr, CString};

unsafe extern "C" {
    fn rhvideo_av_request(webview: *mut c_void, json: *const c_char) -> *mut c_char;
    fn rhvideo_av_stop(generation: u64);
}

pub(super) fn stop(generation: u64) {
    // Asynchronous on main, scoped to the retiring session.
    unsafe { rhvideo_av_stop(generation) };
}

fn slot(args: &Value) -> Result<(), String> {
    if !args["key"].as_str().is_some_and(|key| {
        !key.is_empty()
            && key.len() <= 96
            && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    }) || args["revision"].as_u64().unwrap_or(0) == 0
        || !(args["expectedInput"].is_null() || args["expectedInput"].is_u64())
    {
        return Err("播放器标识无效".into());
    }
    Ok(())
}

pub(super) async fn request(
    app: AppHandle,
    action: &str,
    args: Value,
    url: Option<String>,
    generation: u64,
) -> Result<Value, String> {
    let action = action.strip_prefix("shared.media.").ok_or("无效播放操作")?;
    match action {
        "open" | "close" | "control" => slot(&args)?,
        "state" => (),
        "bounds" => {
            let items = args["items"]
                .as_array()
                .filter(|a| a.len() <= 32)
                .ok_or("画面数量无效")?;
            for item in items {
                slot(item)?;
                for name in [
                    "x",
                    "y",
                    "width",
                    "height",
                    "opacity",
                    "rotation",
                    "viewportWidth",
                ] {
                    if !item[name]
                        .as_f64()
                        .is_some_and(|v| v.is_finite() && v.abs() <= 100000.)
                    {
                        return Err("播放器坐标无效".into());
                    }
                }
            }
        }
        _ => return Err("未知播放操作".into()),
    }
    let input = CString::new(
        json!({
            "action":action,"args":args,"url":url,"generation":generation
        })
        .to_string(),
    )
    .map_err(|_| "无效播放参数")?;
    let window = app
        .get_webview_window("window-rhvideo")
        .ok_or("媒体窗口已关闭")?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |webview| {
            let reply = if !shared_session_is_current(generation) {
                Err("媒体账户已改变".to_owned())
            } else {
                // The pointer is borrowed only within this callback. The reply
                // is a strdup'd JSON string owned by us, even when parsing fails.
                unsafe {
                    let raw = rhvideo_av_request(webview.inner().cast(), input.as_ptr());
                    if raw.is_null() {
                        Err("AVPlayer 无法处理请求".to_owned())
                    } else {
                        let value = serde_json::from_slice::<Value>(CStr::from_ptr(raw).to_bytes());
                        libc::free(raw.cast());
                        value.map_err(|_| "AVPlayer 状态无效".to_owned())
                    }
                }
            };
            let _ = tx.send(reply);
        })
        .map_err(|e| e.to_string())?;
    let result = rx.await.map_err(|_| "播放器已关闭")??;
    if let Some(error) = result["error"].as_str() {
        return Err(error.into());
    }
    Ok(result)
}
