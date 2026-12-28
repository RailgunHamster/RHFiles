//! Native workspace runtime. The OS window, rh_text atlas, scroll memory and input
//! capture outlive individual verified layout libraries.
#[cfg(any(test, target_os = "android", target_os = "linux"))]
mod cjk;
mod engine;
mod gpu;
#[cfg(feature = "tauri-host")]
mod host;
mod icons;
mod input;
mod render;
mod text;
pub use engine::{Engine, Frame, Reply};
pub use gpu::Gpu;
#[cfg(feature = "tauri-host")]
pub use host::*;
pub use render::Painter;
