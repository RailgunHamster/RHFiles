use super::{on_ui, Gpu, Runtime, WebviewWindow};
use raw_window_handle::{Win32WindowHandle, WindowsDisplayHandle};
use std::{
    mem::zeroed,
    num::NonZeroIsize,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::Gdi::{
        CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, ValidateRect,
        RGN_DIFF,
    },
    System::LibraryLoader::GetModuleHandleW,
    UI::WindowsAndMessaging::*,
};
pub(super) struct Target {
    handle: isize,
    parent: isize,
    pub(super) video: bool,
    regions: Vec<[i32; 5]>,
}
unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match msg {
        WM_NCHITTEST => HTTRANSPARENT as isize,
        WM_MOUSEACTIVATE => MA_NOACTIVATE as isize,
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            ValidateRect(hwnd, null());
            0
        }
        _ => DefWindowProcW(hwnd, msg, w, l),
    }
}
pub(super) fn attach<R: Runtime>(window: &WebviewWindow<R>) -> Result<Target, String> {
    on_ui(window, move |w| {
        let parent = w.hwnd().map_err(|e| e.to_string())?.0;
        let name: Vec<u16> = "RHFiles.EguiWorkspace.v1\0".encode_utf16().collect();
        unsafe {
            let mut bounds: RECT = zeroed();
            if GetClientRect(parent, &mut bounds) == 0 {
                return Err("No client rectangle".into());
            }
            let instance = GetModuleHandleW(null());
            let class = WNDCLASSW {
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(proc),
                hInstance: instance,
                lpszClassName: name.as_ptr(),
                ..zeroed()
            };
            if RegisterClassW(&class) == 0 && GetLastError() != ERROR_CLASS_ALREADY_EXISTS {
                return Err(std::io::Error::last_os_error().to_string());
            }
            // HTTRANSPARENT alone only searches siblings on the same thread.
            // WebView2 owns a separate input HWND. A transparent layered child
            // lets Windows route input through it, even across GUI threads.
            let handle = CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_LAYERED,
                name.as_ptr(),
                null(),
                WS_CHILD | WS_CLIPSIBLINGS,
                0,
                0,
                bounds.right,
                bounds.bottom,
                parent,
                null_mut(),
                instance,
                null(),
            );
            if handle.is_null() {
                return Err(std::io::Error::last_os_error().to_string());
            }
            if SetLayeredWindowAttributes(handle, 0, 255, LWA_ALPHA) == 0 {
                let error = std::io::Error::last_os_error();
                DestroyWindow(handle);
                return Err(error.to_string());
            }
            Ok(Target {
                handle: handle as isize,
                parent: parent as isize,
                video: false,
                regions: Vec::new(),
            })
        }
    })
}
impl Target {
    pub(super) fn update_regions(&mut self, model: &rhfiles_ui_kit::Model, scale: f32) -> bool {
        let menus = model.overlay.iter().flat_map(|p| &p.menu_rects);
        let regions: Vec<_> = model
            .web_regions
            .iter()
            .map(|b| (b, 0.))
            .chain(menus.map(|b| (b, 22.))) // CSS menu corner diameter
            .map(|(b, d)| [b.x, b.y, b.right(), b.bottom(), d].map(|v| (v * scale).round() as i32))
            .filter(|[x, y, r, b, _]| r > x && b > y)
            .collect();
        if self.regions == regions {
            return false;
        }
        self.regions = regions;
        true
    }

    pub(super) fn gpu(&self) -> Result<Gpu, String> {
        let hwnd = Win32WindowHandle::new(
            NonZeroIsize::new(self.handle).ok_or("Missing workspace window")?,
        );
        // SAFETY: this child belongs to this Tauri window, and is held by
        // WindowSurface until after the wgpu swapchain has been released.
        unsafe { Gpu::for_window(WindowsDisplayHandle::new().into(), hwnd.into()) }
    }
    pub(super) fn visible<R: Runtime>(
        &self,
        window: &WebviewWindow<R>,
        show: bool,
    ) -> Result<(), String> {
        let hwnd = self.handle;
        let parent = self.parent;
        let file_viewer = self.video && window.label() == "window-file-viewer";
        let regions = self.regions.clone();
        on_ui(window, move |_| unsafe {
            if GetParent(hwnd as HWND) as isize != parent {
                return Err("Workspace parent disappeared".into());
            }
            let mut bounds: RECT = zeroed();
            if GetClientRect(parent as HWND, &mut bounds) == 0 {
                return Err("No client area".into());
            }
            if show {
                // Windows owns the region only after a successful SetWindowRgn.
                let mut surface = null_mut();
                if !regions.is_empty() {
                    surface = CreateRectRgn(0, 0, bounds.right, bounds.bottom);
                    if surface.is_null() {
                        return Err("Cannot allocate workspace region".into());
                    }
                    for [x, y, r, b, diameter] in regions {
                        let hole = if diameter == 0 {
                            CreateRectRgn(x, y, r, b)
                        } else {
                            CreateRoundRectRgn(x, y, r + 1, b + 1, diameter, diameter)
                        };
                        let ok =
                            !hole.is_null() && CombineRgn(surface, surface, hole, RGN_DIFF) != 0;
                        if !hole.is_null() {
                            DeleteObject(hole);
                        }
                        if !ok {
                            DeleteObject(surface);
                            return Err("Cannot clip web control".into());
                        }
                    }
                }
                if SetWindowRgn(hwnd as HWND, surface, 1) == 0 {
                    if !surface.is_null() {
                        DeleteObject(surface);
                    }
                    return Err("Cannot update workspace region".into());
                }
            }
            let flags = SWP_NOACTIVATE
                | if show {
                    SWP_SHOWWINDOW
                } else {
                    SWP_HIDEWINDOW | SWP_NOZORDER
                };
            // The file player owns a clipped, click-through child HWND. A
            // resize or the first workspace frame must not put our opaque
            // swapchain over it. Keep the player above the chrome and the
            // chrome above WebView2. Both children are owned by this UI thread.
            let mut after = HWND_TOP;
            if show && file_viewer {
                let class: Vec<u16> = "RHFilesNativeVideoSurface\0".encode_utf16().collect();
                let video = FindWindowExW(parent as HWND, null_mut(), class.as_ptr(), null());
                if !video.is_null()
                    && GetWindowLongPtrW(video, GWL_STYLE) as u32 & WS_VISIBLE != 0
                    && GetWindowThreadProcessId(video, null_mut())
                        == GetWindowThreadProcessId(hwnd as HWND, null_mut())
                {
                    if SetWindowPos(
                        video,
                        HWND_TOP,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
                    ) == 0
                    {
                        return Err(std::io::Error::last_os_error().to_string());
                    }
                    after = video;
                }
            }
            if SetWindowPos(
                hwnd as HWND,
                after,
                0,
                0,
                bounds.right,
                bounds.bottom,
                flags,
            ) == 0
            {
                return Err(std::io::Error::last_os_error().to_string());
            }
            Ok(())
        })
    }
}
impl Drop for Target {
    fn drop(&mut self) {
        unsafe {
            let hwnd = self.handle as HWND;
            if GetParent(hwnd) as isize == self.parent
                && GetWindowLongPtrW(hwnd, GWLP_WNDPROC) == proc as *const () as isize
            {
                PostMessageW(hwnd, WM_CLOSE, 0, 0);
            }
        }
    }
}
