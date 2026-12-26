use super::{Gpu, Runtime, WebviewWindow};
use jni::{
    objects::{JObject, JValue},
    JNIEnv,
};
use raw_window_handle::{AndroidDisplayHandle, AndroidNdkWindowHandle};
use std::{ffi::c_void, ptr::NonNull, sync::mpsc, time::Duration};
#[link(name = "android")]
extern "C" {
    fn ANativeWindow_fromSurface(
        env: *mut jni::sys::JNIEnv,
        surface: jni::sys::jobject,
    ) -> *mut c_void;
    fn ANativeWindow_release(window: *mut c_void);
}
pub(super) struct Target(usize);
fn on_activity<R: Runtime, T: Send + 'static>(
    w: &WebviewWindow<R>,
    f: impl FnOnce(&mut JNIEnv<'_>, &JObject<'_>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    w.with_webview(move |webview| {
        webview.jni_handle().exec(move |env, activity, _| {
            let result = f(env, activity);
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_clear();
            }
            let _ = tx.send(result);
        })
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(4))
        .map_err(|_| "Workspace Activity is not attached".to_string())?
}
pub(super) fn attach<R: Runtime>(w: &WebviewWindow<R>) -> Result<Target, String> {
    for _ in 0..64 {
        if let Some(target) = on_activity(w, |env, activity| {
            let surface = env
                .call_method(
                    activity,
                    "workspaceSurface",
                    "()Landroid/view/Surface;",
                    &[],
                )
                .and_then(|v| v.l())
                .map_err(|e| e.to_string())?;
            if surface.is_null() {
                return Ok(None);
            }
            // SAFETY: a live Java Surface from our activity, borrowed on its JNI thread.
            let window =
                unsafe { ANativeWindow_fromSurface(env.get_native_interface(), surface.as_raw()) };
            let _ = env.delete_local_ref(surface);
            Ok((!window.is_null()).then_some(Target(window as usize)))
        })? {
            return Ok(target);
        }
        std::thread::sleep(Duration::from_millis(32));
    }
    Err("No Android workspace texture".into())
}
impl Target {
    pub(super) fn gpu(&self) -> Result<Gpu, String> {
        let raw = AndroidNdkWindowHandle::new(
            NonNull::new(self.0 as *mut c_void).ok_or("Invalid native window")?,
        );
        // SAFETY: ANativeWindow_fromSurface acquired its own reference.
        unsafe { Gpu::for_window(AndroidDisplayHandle::new().into(), raw.into()) }
    }
    pub(super) fn visible<R: Runtime>(
        &self,
        w: &WebviewWindow<R>,
        show: bool,
    ) -> Result<(), String> {
        on_activity(w, move |env, activity| {
            let active = env
                .call_method(
                    activity,
                    "workspaceVisible",
                    "(Z)Z",
                    &[JValue::Bool(show.into())],
                )
                .and_then(|x| x.z())
                .map_err(|e| e.to_string())?;
            if show && !active {
                return Err("Android workspace detached".into());
            }
            Ok(())
        })
    }
}
impl Drop for Target {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe { ANativeWindow_release(self.0 as *mut c_void) }
        }
    }
}
