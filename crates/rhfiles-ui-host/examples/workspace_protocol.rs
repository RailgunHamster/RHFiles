//! Deterministic local test bridge. No network, paths, file operations or app profile.
//! Each line contains one wire request from a synthetic UI fixture. The optional
//! capture name is constrained to a single PNG stem inside a caller-owned folder.
use rhfiles_ui_host::{Engine, Frame, Gpu, Painter};
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Write},
    path::PathBuf,
};
struct Runner {
    directory: PathBuf,
    engine: Engine,
    gpu: Option<Gpu>,
    painter: Painter,
    scale: f32,
    received: std::collections::HashSet<String>,
}
impl Runner {
    fn process(&mut self, message: Value) -> Result<Value, String> {
        if let Some(name) = message["capture"].as_str() {
            if name.is_empty()
                || name.len() > 50
                || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                return Err("Invalid test frame name".into());
            }
            if self.gpu.is_none() {
                self.gpu = Some(Gpu::offscreen()?);
            }
            let gpu = self.gpu.as_mut().unwrap();
            let painting = self
                .painter
                .paint(&self.engine, self.scale, gpu.limit, &mut vec![]);
            let image = gpu.capture(painting)?;
            image
                .save(self.directory.join(format!("{name}.png")))
                .map_err(|e| e.to_string())?;
            return Ok(
                json!({"backend":gpu.backend,"width":image.width(),"height":image.height()}),
            );
        }
        if let Some(hide) = message.get("hide") {
            self.engine.suspend();
            if hide["release"] == true {
                self.engine = Engine::default();
                self.painter = Painter::default();
                self.gpu = None;
                self.received.clear();
            }
            return Ok(Value::Null);
        }
        let mut frame: Frame = serde_json::from_value(message).map_err(|e| e.to_string())?;
        self.scale = frame.scale;
        let images = std::mem::take(&mut frame.images);
        let mut result = self.engine.update(frame)?;
        // The production host requests missing textures on every paint. Here we
        // paint only on capture, so request them ahead of that first screenshot.
        self.received.extend(images.iter().map(|v| v.key.clone()));
        self.painter.ingest(images);
        for item in &self.engine.scene.draw {
            if let rhfiles_ui_kit::Paint::Image(_, key, _)
            | rhfiles_ui_kit::Paint::Photo(_, key, ..) = item
            {
                if !self.received.contains(key) && !result.images.contains(key) {
                    result.images.push(key.clone());
                    if result.images.len() == 64 {
                        break;
                    }
                }
            }
        }
        result.backend = "native-cordis-test".into();
        serde_json::to_value(result).map_err(|e| e.to_string())
    }
}
fn main() -> io::Result<()> {
    let mut runner = Runner {
        directory: std::env::args_os()
            .nth(1)
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(".")),
        engine: Engine::default(),
        gpu: None,
        painter: Painter::default(),
        scale: 1.,
        received: Default::default(),
    };
    let mut output = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let line = line?;
        let result = serde_json::from_str(&line)
            .map_err(|e| e.to_string())
            .and_then(|value| runner.process(value));
        let response = match result {
            Ok(value) => json!({"ok":value}),
            Err(e) => json!({"error":e}),
        };
        writeln!(output, "{response}")?;
        output.flush()?;
    }
    Ok(())
}
