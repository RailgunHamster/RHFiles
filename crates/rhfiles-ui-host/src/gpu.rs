//! One device, egui renderer and presentation surface per top-level window.
//! Rendering is demand-driven. A background window has no frame loop.
use crate::render::Painting;
use egui_wgpu::{Renderer, ScreenDescriptor};
use wgpu::{self as w, TextureFormat};

fn instance_descriptor(android: bool) -> w::InstanceDescriptor {
    let mut descriptor = w::InstanceDescriptor {
        backends: w::Backends::PRIMARY,
        ..Default::default()
    };
    if android {
        descriptor.backends = w::Backends::VULKAN;
        // The emulator's ranchu driver faults in vkSetDebugUtilsObjectNameEXT.
        // wgpu-hal enables VK_EXT_debug_utils only with DEBUG. Leave validation
        // and the Vulkan renderer intact and omit just this debug extension.
        descriptor.flags.remove(w::InstanceFlags::DEBUG);
    }
    descriptor
}

#[test]
fn android_uses_vulkan_without_driver_debug_labels() {
    let android = instance_descriptor(true);
    assert_eq!(android.backends, w::Backends::VULKAN);
    assert!(!android.flags.contains(w::InstanceFlags::DEBUG));
    assert_eq!(
        android.flags.contains(w::InstanceFlags::VALIDATION),
        w::InstanceDescriptor::default()
            .flags
            .contains(w::InstanceFlags::VALIDATION)
    );
    assert!(!instance_descriptor(false)
        .backends
        .contains(w::Backends::GL));
}

pub struct Gpu {
    surface: Option<w::Surface<'static>>,
    config: Option<w::SurfaceConfiguration>,
    device: w::Device,
    queue: w::Queue,
    renderer: Renderer,
    pub backend: String,
    pub limit: u32,
}
impl Gpu {
    #[cfg(all(target_os = "macos", feature = "tauri-host"))]
    pub(crate) unsafe fn for_layer(layer: *mut std::ffi::c_void) -> Result<Self, String> {
        Self::create(Some(w::SurfaceTargetUnsafe::CoreAnimationLayer(layer)))
    }
    pub fn offscreen() -> Result<Self, String> {
        Self::create(None)
    }
    /// # Safety
    /// The platform host owns both handles and keeps them alive until the Gpu
    /// is dropped. They originate from the window, never from the IPC packet.
    pub unsafe fn for_window(
        display: raw_window_handle::RawDisplayHandle,
        window: raw_window_handle::RawWindowHandle,
    ) -> Result<Self, String> {
        Self::create(Some(w::SurfaceTargetUnsafe::RawHandle {
            raw_display_handle: display,
            raw_window_handle: window,
        }))
    }
    fn create(target: Option<w::SurfaceTargetUnsafe>) -> Result<Self, String> {
        let instance = w::Instance::new(&instance_descriptor(cfg!(target_os = "android")));
        // SAFETY: the only caller with Some(target) is for_window above.
        let surface = target
            .map(|raw| unsafe { instance.create_surface_unsafe(raw) })
            .transpose()
            .map_err(|e| e.to_string())?;
        let adapter = pollster::block_on(instance.request_adapter(&w::RequestAdapterOptions {
            power_preference: w::PowerPreference::LowPower,
            compatible_surface: surface.as_ref(),
            force_fallback_adapter: false,
        }))
        .ok_or("No GPU compatible with the RHFiles window")?;
        let info = adapter.get_info();
        let backend = format!("egui/wgpu {:?} · {}", info.backend, info.name);
        let limits = w::Limits::downlevel_defaults()
            .using_alignment(adapter.limits())
            .using_resolution(adapter.limits());
        let limit = limits.max_texture_dimension_2d;
        let (device, queue) = pollster::block_on(adapter.request_device(
            &w::DeviceDescriptor {
                label: Some("RHFiles workspace"),
                required_features: w::Features::empty(),
                required_limits: limits,
                memory_hints: w::MemoryHints::MemoryUsage,
            },
            None,
        ))
        .map_err(|e| e.to_string())?;
        let mut config = None;
        let mut format = TextureFormat::Rgba8Unorm;
        if let Some(s) = &surface {
            let caps = s.get_capabilities(&adapter);
            let mut cfg = s
                .get_default_config(&adapter, 1, 1)
                .ok_or("No supported swapchain configuration")?;
            format = caps
                .formats
                .iter()
                .copied()
                .find(|fmt| matches!(fmt, TextureFormat::Rgba8Unorm | TextureFormat::Bgra8Unorm))
                .unwrap_or(cfg.format);
            cfg.format = format;
            cfg.present_mode = w::PresentMode::AutoVsync;
            cfg.desired_maximum_frame_latency = 2;
            cfg.width = 0;
            cfg.height = 0;
            config = Some(cfg);
        }
        let renderer = Renderer::new(&device, format, None, 1, false);
        Ok(Self {
            surface,
            config,
            renderer,
            device,
            queue,
            backend,
            limit,
        })
    }
    fn check_extent(&self, size: [u32; 2]) -> Result<(), String> {
        if size.iter().any(|n| *n == 0 || *n > self.limit)
            || size[0] as u64 * size[1] as u64 > 48_000_000
        {
            return Err("GPU workspace size is out of range".into());
        }
        Ok(())
    }
    pub fn present(&mut self, painting: Painting) -> Result<(), String> {
        self.present_frame(painting, false)
    }
    pub(crate) fn present_frame(&mut self, painting: Painting, tabbed: bool) -> Result<(), String> {
        let size = painting.size;
        self.check_extent(size)?;
        let s = self.surface.as_ref().ok_or("No presentation window")?;
        let cfg = self
            .config
            .as_mut()
            .ok_or("No presentation configuration")?;
        // Remote Windows desktops can hold a FIFO frame for several refreshes.
        // Select once on the file workspace's first presentation. Reconfiguring
        // the swapchain on pointer down/up stalls the very first drag frame.
        // Frames remain demand-driven. Other surfaces keep their normal policy.
        if cfg.width == 0 && cfg!(windows) && tabbed {
            cfg.present_mode = w::PresentMode::AutoNoVsync;
        }
        if cfg.width != size[0] || cfg.height != size[1] {
            cfg.width = size[0];
            cfg.height = size[1];
            s.configure(&self.device, cfg);
        }
        let frame = match s.get_current_texture() {
            Ok(f) => f,
            Err(w::SurfaceError::Lost | w::SurfaceError::Outdated) => {
                s.configure(&self.device, cfg);
                s.get_current_texture().map_err(|e| e.to_string())?
            }
            Err(e) => return Err(e.to_string()),
        };
        let view = frame.texture.create_view(&Default::default());
        self.render(painting, &view);
        frame.present();
        Ok(())
    }
    fn render(&mut self, painting: Painting, view: &w::TextureView) {
        let screen = ScreenDescriptor {
            size_in_pixels: painting.size,
            pixels_per_point: painting.scale,
        };
        for (id, delta) in &painting.textures.set {
            self.renderer
                .update_texture(&self.device, &self.queue, *id, delta);
        }
        let mut encoder = self
            .device
            .create_command_encoder(&w::CommandEncoderDescriptor {
                label: Some("Workspace widgets"),
            });
        let commands = self.renderer.update_buffers(
            &self.device,
            &self.queue,
            &mut encoder,
            &painting.jobs,
            &screen,
        );
        {
            let mut pass = encoder
                .begin_render_pass(&w::RenderPassDescriptor {
                    label: Some("RHFiles"),
                    color_attachments: &[Some(w::RenderPassColorAttachment {
                        view,
                        resolve_target: None,
                        ops: w::Operations {
                            load: w::LoadOp::Clear(w::Color::BLACK),
                            store: w::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                })
                .forget_lifetime();
            self.renderer.render(&mut pass, &painting.jobs, &screen);
        }
        self.queue.submit(
            commands
                .into_iter()
                .chain(std::iter::once(encoder.finish())),
        );
        for id in &painting.textures.free {
            self.renderer.free_texture(id);
        }
    }
    /// Off-screen acceptance renders use exactly the same shader and glyph atlas.
    /// Production windows never copy the swapchain to a CPU buffer.
    pub fn capture(&mut self, painting: Painting) -> Result<image::RgbaImage, String> {
        if self.surface.is_some() {
            return Err("capture requires an isolated offscreen renderer".into());
        }
        let [width, height] = painting.size;
        self.check_extent(painting.size)?;
        let size = w::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        };
        let tex = self.device.create_texture(&w::TextureDescriptor {
            label: Some("RHFiles QA"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: w::TextureDimension::D2,
            format: TextureFormat::Rgba8Unorm,
            usage: w::TextureUsages::RENDER_ATTACHMENT | w::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        self.render(painting, &tex.create_view(&Default::default()));
        let stride =
            (width * 4).div_ceil(w::COPY_BYTES_PER_ROW_ALIGNMENT) * w::COPY_BYTES_PER_ROW_ALIGNMENT;
        let buffer = self.device.create_buffer(&w::BufferDescriptor {
            label: None,
            size: stride as u64 * height as u64,
            usage: w::BufferUsages::MAP_READ | w::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let mut encoder = self.device.create_command_encoder(&Default::default());
        encoder.copy_texture_to_buffer(
            tex.as_image_copy(),
            w::TexelCopyBufferInfo {
                buffer: &buffer,
                layout: w::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(stride),
                    rows_per_image: None,
                },
            },
            size,
        );
        self.queue.submit(Some(encoder.finish()));
        let (tx, rx) = std::sync::mpsc::channel();
        let slice = buffer.slice(..);
        slice.map_async(w::MapMode::Read, move |r| {
            let _ = tx.send(r);
        });
        let _ = self.device.poll(w::Maintain::Wait);
        rx.recv()
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        let mapped = slice.get_mapped_range();
        let mut out = Vec::with_capacity((width * height * 4) as usize);
        for row in mapped.chunks_exact(stride as usize) {
            out.extend_from_slice(&row[..(width * 4) as usize])
        }
        drop(mapped);
        buffer.unmap();
        image::RgbaImage::from_raw(width, height, out)
            .ok_or_else(|| "Invalid readback dimensions".into())
    }
}
