//! Tauri owns the system event loop and web surfaces. Each active file window has
//! a private native renderer. No screen handles or callable names arrive from JS.
use crate::{Engine, Frame, Gpu, Painter, Reply};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, Weak,
    },
};
use tauri::{Runtime, WebviewWindow};

#[cfg(windows)]
#[path = "platform/windows.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "platform/macos.rs"]
mod platform;
#[cfg(target_os = "android")]
#[path = "platform/android.rs"]
mod platform;
#[cfg(not(any(windows, target_os = "macos", target_os = "android")))]
#[path = "platform/other.rs"]
mod platform;

#[derive(Default, Clone)]
pub struct Workspace(Arc<Mutex<HashMap<String, Arc<Session>>>>);
#[derive(Default)]
struct Session {
    retired: AtomicBool,
    surface: Mutex<Option<WindowSurface>>,
}
struct WindowSurface {
    // Field order matters: dispose the swapchain before its platform handle.
    gpu: Gpu,
    painter: Painter,
    engine: Engine,
    target: platform::Target,
    shown: bool,
    size: [u32; 2],
}
impl Workspace {
    fn get<R: Runtime>(&self, window: &WebviewWindow<R>) -> Result<Arc<Session>, String> {
        let label = window.label();
        if label != "main" && label != "integration-picker" && !label.starts_with("window-") {
            return Err("Only a file workspace may create an egui surface".into());
        }
        let (session, new) = {
            let mut map = self.0.lock().map_err(|_| "Workspace map unavailable")?;
            if let Some(session) = map.get(label) {
                (session.clone(), false)
            } else {
                let session = Arc::new(Session::default());
                map.insert(label.to_owned(), session.clone());
                (session, true)
            }
        };
        if new {
            let key = label.to_owned();
            let weak = Arc::downgrade(&self.0);
            let instance = Arc::downgrade(&session);
            window.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    if let (Some(map), Some(session)) =
                        (Weak::upgrade(&weak), Weak::upgrade(&instance))
                    {
                        session.retired.store(true, Ordering::Release);
                        if let Ok(mut map) = map.lock() {
                            if map.get(&key).is_some_and(|v| Arc::ptr_eq(v, &session)) {
                                map.remove(&key);
                            }
                        }
                        // Never wait for the render thread or driver on the UI callback.
                        tauri::async_runtime::spawn_blocking(move || drop(session));
                    }
                }
            });
        }
        Ok(session)
    }
}
impl Session {
    fn render<R: Runtime>(
        &self,
        window: &WebviewWindow<R>,
        mut frame: Frame,
    ) -> Result<Reply, String> {
        frame.check()?;
        if frame
            .model
            .as_ref()
            .is_some_and(|m| m.phone != cfg!(target_os = "android"))
        {
            return Err("Wrong workspace layout for platform".into());
        }
        let mut locked = self
            .surface
            .lock()
            .map_err(|_| "Workspace rendering previously failed")?;
        if self.retired.load(Ordering::Acquire) {
            return Err("Window was closed".into());
        }
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            if locked.is_none() {
                let target = platform::attach(window)?;
                let gpu = target.gpu()?;
                *locked = Some(WindowSurface {
                    gpu,
                    painter: Painter::default(),
                    engine: Engine::default(),
                    target,
                    shown: false,
                    size: [0; 2],
                });
            }
            let v = locked.as_mut().unwrap();
            let scale = frame.scale;
            let images = std::mem::take(&mut frame.images);
            let begin = std::time::Instant::now();
            let mut output = v.engine.update(frame)?;
            v.painter.ingest(images);
            let paint = v
                .painter
                .paint(&v.engine, scale, v.gpu.limit, &mut output.images);
            let size = paint.size;
            if self.retired.load(Ordering::Acquire) {
                return Err("Window was closed".into());
            }
            let dragging = v.engine.dragging_tab();
            let ready = std::time::Instant::now();
            let tabbed = v.engine.model.panes.iter().any(|p| !p.tabs.is_empty());
            v.gpu.present_frame(paint, tabbed)?;
            if dragging {
                output.tab_drag_us = Some([
                    ready.duration_since(begin).as_micros() as u64,
                    ready.elapsed().as_micros() as u64,
                ]);
            }
            let reposition = !v.shown || v.size != size;
            // The same file-viewer HWND switches between photos and video.
            // Raise photos immediately even if the old decoder is still retiring.
            #[cfg(windows)]
            let reposition = {
                let video = output.panels.iter().any(|kind| kind == "video-viewer");
                let changed = video != v.target.video;
                v.target.video = video;
                let clipped = v.target.update_regions(&v.engine.model, scale);
                reposition || changed || clipped
            };
            if reposition {
                v.target.visible(window, true)?;
                v.shown = true;
                v.size = size;
            }
            output.backend = v.gpu.backend.clone();
            Ok(output)
        }))
        .unwrap_or_else(|_| Err("GPU workspace panic; switching to compatible view".into()));
        if result.is_err() {
            if let Some(v) = locked.take() {
                let _ = v.target.visible(window, false);
            }
        }
        result
    }
}

#[tauri::command]
pub async fn workspace_frame<R: Runtime>(
    window: WebviewWindow<R>,
    store: tauri::State<'_, Workspace>,
    frame: Frame,
) -> Result<Reply, String> {
    let session = store.get(&window)?;
    tauri::async_runtime::spawn_blocking(move || session.render(&window, frame))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn workspace_hide<R: Runtime>(
    window: WebviewWindow<R>,
    store: tauri::State<'_, Workspace>,
    session: String,
    release: bool,
) -> Result<(), String> {
    let s = store.get(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut locked = s.surface.lock().map_err(|_| "Workspace lock unavailable")?;
        if let Some(v) = locked.as_mut() {
            // A previous document's pagehide cannot cover its successor.
            if session != v.engine.session {
                return Ok(());
            }
            v.target.visible(&window, false)?;
            v.shown = false;
            v.engine.suspend();
            if release {
                *locked = None;
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(any(windows, target_os = "macos"))]
fn on_ui<R: Runtime, T: Send + 'static>(
    window: &WebviewWindow<R>,
    f: impl FnOnce(&WebviewWindow<R>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let w = window.clone();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            let _ = tx.send(f(&w));
        })
        .map_err(|e| e.to_string())?;
    rx.recv_timeout(std::time::Duration::from_secs(10))
        .map_err(|_| "Main window did not respond".to_owned())?
}
