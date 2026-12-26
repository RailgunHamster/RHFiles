use super::{Gpu, Runtime, WebviewWindow};
pub(super) struct Target;
pub(super) fn attach<R: Runtime>(_: &WebviewWindow<R>) -> Result<Target, String> {
    Err("Native surface unavailable on this platform".into())
}
impl Target {
    pub(super) fn gpu(&self) -> Result<Gpu, String> {
        Err("No presentation surface".into())
    }
    pub(super) fn visible<R: Runtime>(&self, _: &WebviewWindow<R>, _: bool) -> Result<(), String> {
        Ok(())
    }
}
