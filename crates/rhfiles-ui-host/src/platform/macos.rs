use super::{on_ui, Gpu, Runtime, WebviewWindow};
use std::ffi::c_void;
extern "C" {
    fn rhfiles_workspace_create(window: *mut c_void, layer: *mut *mut c_void) -> *mut c_void;
    fn rhfiles_workspace_visible(view: *mut c_void, visible: bool);
    fn rhfiles_workspace_release(view: *mut c_void);
}
pub(super) struct Target {
    view: usize,
    layer: usize,
}
pub(super) fn attach<R: Runtime>(window: &WebviewWindow<R>) -> Result<Target, String> {
    on_ui(window, |w| {
        let parent = w.ns_window().map_err(|e| e.to_string())?;
        let mut layer = std::ptr::null_mut();
        // SAFETY: running on the AppKit thread with an owned window.
        let view = unsafe { rhfiles_workspace_create(parent, &mut layer) };
        if view.is_null() || layer.is_null() {
            return Err("Cannot create Metal workspace".into());
        }
        Ok(Target {
            view: view as usize,
            layer: layer as usize,
        })
    })
}
impl Target {
    pub(super) fn gpu(&self) -> Result<Gpu, String> {
        // SAFETY: view owns this CAMetalLayer for the whole swapchain lifetime.
        unsafe { Gpu::for_layer(self.layer as *mut c_void) }
    }
    pub(super) fn visible<R: Runtime>(
        &self,
        window: &WebviewWindow<R>,
        show: bool,
    ) -> Result<(), String> {
        let view = self.view;
        on_ui(window, move |_| {
            unsafe { rhfiles_workspace_visible(view as *mut c_void, show) };
            Ok(())
        })
    }
}
impl Drop for Target {
    fn drop(&mut self) {
        unsafe { rhfiles_workspace_release(self.view as *mut c_void) }
    }
}
