use crate::engine::{Bitmap, Engine};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use egui::{self as e, pos2, vec2, Color32 as Color, Rect, TextureHandle};
use rhfiles_ui_kit::{Bounds, Model, Paint};
use std::collections::HashMap;

pub struct Painting {
    pub size: [u32; 2],
    pub scale: f32,
    pub jobs: Vec<e::ClippedPrimitive>,
    pub textures: e::TexturesDelta,
}
struct CachedImage {
    handle: TextureHandle,
    seen: u64,
    bytes: usize,
}
struct DragTexture {
    columns: usize,
    kinds: Vec<(String, usize)>,
    handle: TextureHandle,
}

// Rasterize miniature folders and documents once per dense selection.
// Bound work by the available pixels even when Select All spans millions of rows.
fn drag_image(columns: usize, kinds: &[(String, usize)]) -> e::ColorImage {
    let count: usize = kinds.iter().map(|(_, n)| n).sum();
    let rows = count.div_ceil(columns);
    let tile = (1024 / columns.max(rows)).clamp(1, 12);
    let width = columns.min(1024);
    let height = rows.min(1024);
    let mut image = e::ColorImage::new([width * tile, height * tile], Color::TRANSPARENT);
    let mut runs = kinds.iter();
    let mut end = 0;
    let mut folder = false;
    for row in 0..height {
        for col in 0..width {
            let index = (row * rows / height) * columns + col * columns / width;
            if index >= count {
                break;
            }
            while index >= end {
                let (id, n) = runs.next().expect("validated icon totals");
                end += n;
                folder = id == "folder";
            }
            for y in 0..tile {
                for x in 0..tile {
                    let px = x * 12 / tile;
                    let py = y * 12 / tile;
                    let tab = folder && (1..6).contains(&px) && (2..4).contains(&py);
                    let filled = if tile < 4 {
                        tile == 1 || (x + 1 < tile && y + 1 < tile)
                    } else if folder {
                        tab || ((1..11).contains(&px) && (4..10).contains(&py))
                    } else {
                        (2..10).contains(&px) && (1..11).contains(&py) && (px < 7 || py >= 4)
                    };
                    if filled {
                        image[(col * tile + x, row * tile + y)] = if tab {
                            Color::from_rgb(224, 160, 53)
                        } else if folder {
                            Color::from_rgb(249, 197, 92)
                        } else {
                            Color::from_rgb(74, 144, 215)
                        };
                    }
                }
            }
        }
    }
    image
}

pub struct Painter {
    ctx: e::Context,
    clock: std::time::Instant,
    images: HashMap<String, CachedImage>,
    drag_texture: Option<DragTexture>,
    failed: HashMap<String, u64>,
    frame: u64,
    text: crate::text::Text,
}
impl Default for Painter {
    fn default() -> Self {
        let ctx = e::Context::default();
        Self {
            ctx,
            images: HashMap::new(),
            drag_texture: None,
            failed: HashMap::new(),
            frame: 0,
            text: Default::default(),
            clock: std::time::Instant::now(),
        }
    }
}
pub(crate) fn bounds(b: Bounds) -> Rect {
    Rect::from_min_size(pos2(b.x, b.y), vec2(b.w, b.h))
}
fn parse(s: &str) -> Option<Color> {
    let h = s.strip_prefix('#')?;
    if h.len() == 8 {
        let [r, g, b, a] = u32::from_str_radix(h, 16).ok()?.to_be_bytes();
        return Some(Color::from_rgba_unmultiplied(r, g, b, a));
    }
    if h.len() != 6 {
        return None;
    }
    let value = u32::from_str_radix(h, 16).ok()?;
    Some(Color::from_rgb(
        (value >> 16) as u8,
        (value >> 8) as u8,
        value as u8,
    ))
}
pub(crate) fn color(m: &Model, key: &str) -> Color {
    if let Some(c) = m
        .palette
        .get(key)
        .and_then(|v| parse(v))
        .or_else(|| parse(key))
    {
        return c;
    }
    let (light, dark) = match key {
        "" => return Color::TRANSPARENT,
        "marqueeFill" => return color(m, "accent").gamma_multiply(0.16),
        "dragShadow" => return Color::from_black_alpha(28),
        "veil" => return Color::from_black_alpha(82),
        "background" => (if m.phone { 0xf4f7fc } else { 0xf6f7f9 }, 0x17191d),
        "card" | "input" => (0xffffff, 0x1f2228),
        "header" => (0xfbfcfe, 0x23272d),
        "sidebar" => (0xf3f5f8, 0x1a1d22),
        "soft" => (0xeef1f5, 0x272b33),
        "border" => (0xe1e5ec, 0x323742),
        "divider" => (0xeaeef4, 0x2d313a),
        "text" => (if m.phone { 0x34425e } else { 0x1a1d24 }, 0xeef0f4),
        "sub" => (0x424854, 0xc9ced8),
        "muted" => (if m.phone { 0x687895 } else { 0x68707e }, 0xa2adbe),
        "dim" => (0x8e96a4, 0x8792a3),
        "accent" => (if m.phone { 0x5572d8 } else { 0x146ef5 }, 0x58a6ff),
        "accentSoft" => (0xc7d5f2, 0x50638c),
        "selected" => (0xe8f1ff, 0x233a59),
        "hover" => (0xeaeef4, 0x343943),
        "scroll" => (0xc2cbd8, 0x566375),
        "gold" => (0xe4a521, 0xffc24a),
        "danger" => (0xd04054, 0xff8892),
        "file" => (0x4e8bc7, 0x7eaff8),
        "white" => (0xffffff, 0xffffff),
        _ => (0x68707e, 0x99a1b0),
    };
    let c = if m.dark { dark } else { light };
    Color::from_rgb((c >> 16) as u8, (c >> 8) as u8, c as u8)
}
fn decode_image(data: &str, photo: bool) -> Option<e::ColorImage> {
    // Limit the pixel buffer *before* decoding. Uncompressed tiles have
    // already been decoded by the platform codec, including EXIF orientation.
    if let Some(raw) = data.strip_prefix("rgba8:") {
        if !photo {
            return None;
        }
        let (size, bytes) = raw.split_once(',')?;
        let (w, h) = size.split_once('x')?;
        let w = w.parse::<usize>().ok()?;
        let h = h.parse::<usize>().ok()?;
        if !(1..=832).contains(&w) || !(1..=832).contains(&h) {
            return None;
        }
        let bytes = STANDARD.decode(bytes).ok()?;
        if bytes.len() != w * h * 4 {
            return None;
        }
        return Some(e::ColorImage::from_rgba_unmultiplied([w, h], &bytes));
    }
    let encoded = data.split_once(',').map_or(data, |(_, bytes)| bytes);
    let bytes = STANDARD.decode(encoded).ok()?;
    let mut read = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?;
    let mut lim = image::Limits::default();
    lim.max_image_width = Some(4096);
    lim.max_image_height = Some(4096);
    lim.max_alloc = Some(48 * 1024 * 1024);
    read.limits(lim);
    let mut rgba = read.decode().ok()?;
    let edge = if photo { 2048 } else { 640 };
    if rgba.width() > edge || rgba.height() > edge {
        rgba = rgba.thumbnail(edge, edge)
    }
    let pixels = rgba.to_rgba8();
    Some(e::ColorImage::from_rgba_unmultiplied(
        [pixels.width() as usize, pixels.height() as usize],
        pixels.as_raw(),
    ))
}
impl Painter {
    pub fn ingest(&mut self, images: Vec<Bitmap>) {
        for Bitmap { key, data } in images {
            // A preview stream replaces its own texture. Other images, including
            // animated image frames, are immutable and may arrive out of order.
            let stream = key.starts_with("photo:video:");
            if !stream && self.images.contains_key(&key) {
                continue;
            }
            let photo = key.starts_with("photo:") || key.starts_with("preview:");
            if let Some(im) = decode_image(&data, photo) {
                self.failed.remove(&key);
                let bytes = im.pixels.len() * 4;
                if stream {
                    if let Some(current) = self.images.get_mut(&key) {
                        current.handle.set(im, e::TextureOptions::LINEAR);
                        current.seen = self.frame;
                        current.bytes = bytes;
                        continue;
                    }
                }
                let handle = self
                    .ctx
                    .load_texture("rhfiles-thumb", im, e::TextureOptions::LINEAR);
                self.images.insert(
                    key,
                    CachedImage {
                        handle,
                        seen: self.frame,
                        bytes,
                    },
                );
            } else {
                self.failed.insert(key, self.frame);
            }
        }
        self.failed
            .retain(|_, t| self.frame.saturating_sub(*t) < 800);
        if self.failed.len() > 1024 {
            self.failed.clear()
        }
    }
    // Prefer textures referenced this frame. Trimming during upload could
    // evict the tile about to be displayed instead of the page just left.
    fn trim(&mut self, engine: &Engine) {
        let mut cost: usize = self.images.values().map(|c| c.bytes).sum();
        let limit = if cfg!(target_os = "android") { 48 } else { 96 } * 1024 * 1024;
        if cost <= limit && self.images.len() <= 512 {
            return;
        }
        let visible: std::collections::HashSet<&str> = engine
            .scene
            .draw
            .iter()
            .filter_map(|op| match op {
                Paint::Photo(_, key, ..) | Paint::Image(_, key, _) => Some(key.as_str()),
                _ => None,
            })
            .collect();
        let mut order: Vec<_> = self
            .images
            .iter()
            .map(|(k, c)| (visible.contains(k.as_str()), c.seen, k.clone()))
            .collect();
        order.sort_unstable();
        for (_, _, key) in order {
            if cost <= limit && self.images.len() <= 512 {
                break;
            }
            if let Some(item) = self.images.remove(&key) {
                cost -= item.bytes;
            }
        }
    }
    pub fn paint(
        &mut self,
        engine: &Engine,
        scale: f32,
        limit: u32,
        wanted: &mut Vec<String>,
    ) -> Painting {
        self.frame += 1;
        self.trim(engine);
        let screen = bounds(engine.screen);
        let mut raw = e::RawInput {
            screen_rect: Some(screen),
            // RAF and pointer event timestamps may arrive out of order, and a
            // WebView navigation resets its time origin while this context lives.
            time: Some(self.clock.elapsed().as_secs_f64()),
            max_texture_side: Some((limit as usize).min(8192)),
            ..Default::default()
        };
        if let Some(info) = raw.viewports.get_mut(&e::ViewportId::ROOT) {
            info.native_pixels_per_point = Some(scale);
        }
        raw.events
            .push(engine.pointer.map_or(e::Event::PointerGone, |[x, y]| {
                e::Event::PointerMoved(pos2(x, y))
            }));
        let m = &engine.model;
        let highlight = engine
            .pointer
            .and_then(|[x, y]| engine.hit(x, y))
            .map(|v| &v.id);
        self.text.begin();
        let output = self.ctx.run(raw, |ctx| {
            let panel = e::CentralPanel::default().frame(e::Frame::NONE);
            panel.show(ctx, |ui| {
                let mut clips = vec![screen];
                let mut painter = ui.painter().clone();
                let (feedback, dense) = engine.desktop_feedback();
                for op in engine.scene.draw.iter().chain(&feedback.draw) {
                    match op {
                        Paint::Clip(b) => {
                            let clip = clips.last().unwrap().intersect(bounds(*b));
                            clips.push(clip);
                            painter = ui.painter().with_clip_rect(clip);
                        }
                        Paint::EndClip => {
                            clips.pop();
                            painter = ui.painter().with_clip_rect(*clips.last().unwrap());
                        }
                        Paint::Box(b, r, fill, stroke) => {
                            let rect = bounds(*b);
                            if m.phone && fill == "scroll" && engine.held_thumb_at(b.cx(), b.cy()) {
                                painter.rect_filled(
                                    rect.expand2(vec2(1., 0.)),
                                    *r + 1.,
                                    color(m, "dim"),
                                );
                            } else if !fill.is_empty() {
                                painter.rect_filled(rect, *r, color(m, fill));
                            }
                            if !stroke.is_empty() {
                                painter.rect_stroke(
                                    rect,
                                    *r,
                                    e::Stroke::new(1.0_f32, color(m, stroke)),
                                    e::StrokeKind::Inside,
                                );
                            }
                        }
                        Paint::Text(b, sz, key, text, align, bold) => {
                            let r = bounds(*b);
                            if !r.intersects(painter.clip_rect()) {
                                continue;
                            }
                            self.text
                                .draw(&painter, r, text, *sz, color(m, key), *align, *bold);
                        }
                        Paint::Icon(b, name, key) => crate::icons::draw(
                            &mut self.text,
                            &painter,
                            bounds(*b),
                            name,
                            color(m, key),
                            m.dark,
                        ),
                        Paint::Photo(b, key, turns, uv, opacity) => {
                            let dest = bounds(*b);
                            if !dest.is_positive()
                                || !dest.intersects(painter.clip_rect())
                                || *opacity == 0
                            {
                                continue;
                            }
                            if let Some(im) = self.images.get_mut(key) {
                                im.seen = self.frame;
                                let uv = bounds(*uv);
                                let source = [
                                    uv.left_top(),
                                    uv.right_top(),
                                    uv.right_bottom(),
                                    uv.left_bottom(),
                                ];
                                let mut mesh = e::Mesh::with_texture(im.handle.id());
                                for (i, pos) in [
                                    dest.left_top(),
                                    dest.right_top(),
                                    dest.right_bottom(),
                                    dest.left_bottom(),
                                ]
                                .into_iter()
                                .enumerate()
                                {
                                    mesh.vertices.push(e::epaint::Vertex {
                                        pos,
                                        uv: source[(i + 4 - *turns as usize) % 4],
                                        color: Color::from_white_alpha(*opacity),
                                    });
                                }
                                mesh.indices.extend([0, 1, 2, 0, 2, 3]);
                                painter.add(e::Shape::mesh(mesh));
                            } else if wanted.len() < 64
                                && !self.failed.contains_key(key)
                                && !wanted.contains(key)
                            {
                                wanted.push(key.clone());
                            }
                        }
                        Paint::Image(b, key, icon) => {
                            if let Some(im) = self.images.get_mut(key) {
                                im.seen = self.frame;
                                let dim = im.handle.size_vec2();
                                let area = bounds(*b);
                                let size = dim * (b.w / dim.x).min(b.h / dim.y);
                                painter.image(
                                    im.handle.id(),
                                    Rect::from_center_size(area.center(), size),
                                    Rect::from_min_max(pos2(0., 0.), pos2(1., 1.)),
                                    Color::WHITE,
                                );
                            } else {
                                if wanted.len() < 64
                                    && !wanted.contains(key)
                                    && !self.failed.contains_key(key)
                                {
                                    wanted.push(key.clone())
                                }
                                let icon_rect = b.square(b.w.min(b.h).min(64.));
                                crate::icons::draw(
                                    &mut self.text,
                                    &painter,
                                    bounds(icon_rect),
                                    icon,
                                    color(m, "file"),
                                    m.dark,
                                );
                            }
                        }
                        Paint::Hit(b, id, radius) => {
                            let rect = bounds(*b).intersect(painter.clip_rect());
                            if rect.is_positive() {
                                // Use a stable egui ID for inspection and accessibility; pointer
                                // capture and gestures belong to the per-window input policy.
                                let _ = ui.interact(
                                    rect,
                                    ui.make_persistent_id((id, b.x.to_bits(), b.y.to_bits())),
                                    e::Sense::hover(),
                                );
                                if *radius >= 0. && highlight == Some(id) && !m.phone {
                                    painter.rect_filled(
                                        rect,
                                        *radius,
                                        color(m, "hover").gamma_multiply(0.56),
                                    );
                                }
                            }
                        }
                    }
                }
                if let Some(grid) = dense {
                    let cached = &mut self.drag_texture;
                    if cached
                        .as_ref()
                        .is_some_and(|t| t.columns != grid.columns || t.kinds != grid.kinds)
                    {
                        *cached = None;
                    }
                    let texture = cached.get_or_insert_with(|| DragTexture {
                        columns: grid.columns,
                        handle: ctx.load_texture(
                            "drag-grid",
                            drag_image(grid.columns, &grid.kinds),
                            e::TextureOptions::LINEAR,
                        ),
                        kinds: grid.kinds,
                    });
                    ui.painter().image(
                        texture.handle.id(),
                        bounds(grid.bounds),
                        Rect::from_min_max(pos2(0., 0.), pos2(1., 1.)),
                        Color::WHITE,
                    );
                } else {
                    self.drag_texture = None;
                }
            });
            self.text.flush();
        });
        let jobs = self.ctx.tessellate(output.shapes, output.pixels_per_point);
        Painting {
            size: [
                (screen.width() * scale).round() as u32,
                (screen.height() * scale).round() as u32,
            ],
            scale: output.pixels_per_point,
            jobs,
            textures: output.textures_delta,
        }
    }
}

#[test]
fn out_of_order_touch_and_reloaded_webview_keep_the_painter_clock_monotonic() {
    use crate::input::Input;
    let mut painter = Painter::default();
    let mut previous = 0.;
    for start in [90_000., 5.] {
        // A navigation can reset the engine without replacing the GPU surface.
        let mut engine = Engine::default();
        engine.screen = rhfiles_ui_kit::rect(0., 0., 360., 640.);
        for (kind, time) in [("move", start), ("tick", start - 3.), ("move", start + 4.)] {
            engine.process(Input {
                kind: kind.to_owned(),
                time,
                x: 40.,
                y: 80.,
                ..Default::default()
            });
            assert!(engine.last_time >= start);
            painter.paint(&engine, 1., 4096, &mut Vec::new());
            let painted = painter.ctx.input(|i| i.time);
            assert!(painted >= previous);
            previous = painted;
        }
    }
}
#[cfg(test)]
mod photo_protocol {
    use super::*;

    #[test]
    fn inline_video_replaces_one_texture_without_mutating_photo_tiles() {
        let mut painter = Painter::default();
        let stream = "photo:video:test";
        let still = "photo:still";
        let send = |p: &mut Painter, data: &str| {
            p.ingest(
                [stream, still]
                    .map(|key| Bitmap {
                        key: key.to_owned(),
                        data: data.to_owned(),
                    })
                    .into(),
            );
        };
        send(&mut painter, "rgba8:1x1,/wAA/w==");
        let id = painter.images[stream].handle.id();
        send(&mut painter, "rgba8:2x1,/wAA/wAA//8=");
        assert_eq!(painter.images[stream].handle.id(), id);
        assert_eq!(painter.images[stream].bytes, 8);
        assert_eq!(painter.images[still].bytes, 4);
        assert_eq!(painter.images.len(), 2);
    }

    #[test]
    fn raw_tiles_check_dimensions_and_pixel_count() {
        let data = "rgba8:1x1,/wAA/w==";
        let pixel = decode_image(data, true).unwrap();
        assert_eq!(pixel.pixels, [Color::RED]);
        assert!(decode_image(data, false).is_none());
        for bad in [
            "rgba8:0x1,",
            "rgba8:2x1,/wAA/w==",
            "rgba8:1x1000000,AABB",
            "rgba8:1x1,%%%%",
        ] {
            assert!(decode_image(bad, true).is_none());
        }
    }
    #[test]
    fn full_preview_does_not_use_thumbnail_limit() {
        let source = image::RgbaImage::new(1280, 120);
        let mut encoded = std::io::Cursor::new(Vec::new());
        source
            .write_to(&mut encoded, image::ImageFormat::Png)
            .unwrap();
        let data = STANDARD.encode(encoded.into_inner());
        assert_eq!(decode_image(&data, false).unwrap().size, [640, 60]);
        assert_eq!(decode_image(&data, true).unwrap().size, [1280, 120]);
    }
}

#[test]
#[ignore = "requires an exclusive GPU and a functioning native wgpu adapter"]
fn physical_coverage_matches_gpu_pixels_across_dpi() {
    use rh_ui::rh_text::FontFamilyKind;
    use rhfiles_ui_kit::rect;
    let mut gpu = crate::Gpu::offscreen().expect("offscreen GPU");
    let mut painter = Painter::default();
    let mut engine = Engine::default();
    let mut reference = crate::text::load_faces();
    engine.screen = rect(0., 0., 192., 48.);
    let mut total = 0;
    for scale in [1., 1.25, 1.5, 1.75, 2., 1.] {
        for size in [11., 12.5, 14., 18., 22.] {
            engine.scene = rhfiles_ui_kit::Scene::new();
            engine.scene.fill(engine.screen, "#000000");
            let mut expected = image::GrayImage::new((192. * scale) as u32, (48. * scale) as u32);
            for (i, ch) in ["文", "件", "路", "A"].into_iter().enumerate() {
                let x = 8. + i as f32 * 48.;
                engine
                    .scene
                    .text(rect(x, 0., 40., 48.), ch, size, "#ffffff", -1, false);
                let px = size * scale;
                let run = reference.shape_text_styled(ch, px, FontFamilyKind::Ui, 400);
                assert_eq!(run.missing_glyph_count, 0);
                assert_eq!(run.glyphs.len(), 1);
                let g = &run.glyphs[0];
                let bitmap = reference
                    .rasterize_hinted_coverage_r8(g.font_index, g.glyph_id, px, 400)
                    .unwrap();
                assert!(bitmap.alpha_r8.iter().any(|a| *a >= 128), "{ch} {px}");
                let (a, d) = reference.font_vertical_metrics_em(g.font_index);
                let left = (x * scale + g.x_offset).round() as i32 + bitmap.left_px;
                let top = (24. * scale + px * (a + d) / 2.).round() as i32
                    - g.y_offset.round() as i32
                    - bitmap.top_px;
                for (j, &alpha) in bitmap.alpha_r8.iter().enumerate() {
                    let col = left + (j as u32 % bitmap.width) as i32;
                    let row = top + (j as u32 / bitmap.width) as i32;
                    expected.put_pixel(col as u32, row as u32, image::Luma([alpha]));
                }
                total += 1;
            }
            let submitted = painter.paint(&engine, scale, gpu.limit, &mut Vec::new());
            let actual = gpu.capture(submitted).unwrap();
            assert_eq!(actual.dimensions(), expected.dimensions());
            let error = actual
                .pixels()
                .zip(expected.pixels())
                .map(|(a, b)| a[0].abs_diff(b[0]))
                .max()
                .unwrap();
            assert!(
                error <= 1,
                "DPI {scale} size {size}, max 8-bit coverage error {error}"
            );
        }
    }
    assert_eq!(total, 120);
    println!(
        "{}: {total} glyph placements, 30 full pixel comparisons, tolerance 1/255",
        gpu.backend
    );
}

#[cfg(any(windows, target_os = "macos", target_os = "android"))]
#[test]
#[ignore = "requires system color emoji and an exclusive GPU"]
fn native_color_and_mask_survive_dpi_changes() {
    use rhfiles_ui_kit::rect;
    let mut gpu = crate::Gpu::offscreen().expect("offscreen GPU");
    #[cfg(target_os = "android")]
    assert!(gpu.backend.to_lowercase().contains("vulkan"), "{}", gpu.backend);
    #[cfg(target_os = "macos")]
    assert!(gpu.backend.to_lowercase().contains("metal"), "{}", gpu.backend);
    let mut painter = Painter::default();
    let mut engine = Engine::default();
    engine.screen = rect(0., 0., 192., 64.);
    engine.scene = rhfiles_ui_kit::Scene::new();
    engine.scene.fill(engine.screen, "#ffffff");
    engine
        .scene
        .text(rect(8., 0., 64., 64.), "😀", 30., "#000000", -1, false);
    engine
        .scene
        .text(rect(80., 0., 96., 64.), "文件", 24., "#000000", -1, false);
    engine
        .scene
        .text(rect(140., 0., 52., 64.), "🇨🇳", 30., "#000000", -1, false);
    for scale in [1., 1.25, 1.5, 1.75, 2., 1.] {
        let submitted = painter.paint(&engine, scale, gpu.limit, &mut Vec::new());
        let image = gpu.capture(submitted).unwrap();
        let split = (72. * scale) as u32;
        let yellow = image
            .enumerate_pixels()
            .filter(|(x, _, p)| *x < split && p[0] > 180 && p[1] > 120 && p[2] < 100)
            .count();
        let flag_red = image
            .enumerate_pixels()
            .filter(|(x, _, p)| *x > (140. * scale) as u32 && p[0] > 165 && p[1] < 95 && p[2] < 90)
            .count();
        let ink = image
            .enumerate_pixels()
            .filter(|(x, _, p)| *x > split && p[0].max(p[1]).max(p[2]) < 60)
            .count();
        assert!(
            yellow > 60 && ink > 30 && flag_red > 80,
            "scale {scale} missing color or text: {yellow} / {ink} / {flag_red}"
        );
        if let Some(dir) = std::env::var_os("RH_UI_SCREENSHOTS") {
            image
                .save(std::path::PathBuf::from(dir).join(format!("emoji-{scale}.png")))
                .unwrap();
        }
    }
}
