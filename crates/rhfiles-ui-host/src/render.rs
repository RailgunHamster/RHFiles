use crate::engine::{Bitmap, Engine};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use egui::{self as e, pos2, vec2, Color32 as Color, FontFamily, FontId, Rect, TextureHandle};
use rhfiles_ui_kit::{Bounds, Model, Paint};
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock},
};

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
pub struct Painter {
    ctx: e::Context,
    clock: std::time::Instant,
    images: HashMap<String, CachedImage>,
    failed: HashMap<String, u64>,
    frame: u64,
    synthesize_bold: bool,
}
fn fonts() -> e::FontDefinitions {
    static FONTS: OnceLock<e::FontDefinitions> = OnceLock::new();
    FONTS
        .get_or_init(|| {
            let mut fonts = e::FontDefinitions::default();
            let mut normal = fonts.families[&FontFamily::Proportional].clone();
            let mut strong = normal.clone();
            let mut load = |key: &str, paths: &[&str], index: u32| -> bool {
                let Some((bytes, index)) = paths.iter().find_map(|name| {
                    let bytes = std::fs::read(name).ok()?;
                    #[cfg(any(target_os = "android", target_os = "linux"))]
                    let index = if key == "cjk" {
                        crate::cjk::simplified_face(&bytes)?
                    } else {
                        index
                    };
                    Some((bytes, index))
                }) else {
                    return false;
                };
                let mut fd = e::FontData::from_owned(bytes);
                fd.index = index;
                fonts.font_data.insert(key.to_string(), Arc::new(fd));
                true
            };
            #[cfg(windows)]
            {
                let root = std::env::var("WINDIR").unwrap_or_else(|_| "C:/Windows".into());
                if load(
                    "system",
                    &[
                        &format!("{root}/Fonts/msyh.ttc"),
                        &format!("{root}/Fonts/simhei.ttf"),
                    ],
                    0,
                ) {
                    normal.insert(0, "system".into());
                    strong.insert(0, "system".into());
                }
                if load("strong", &[&format!("{root}/Fonts/msyhbd.ttc")], 0) {
                    strong.insert(0, "strong".into());
                }
            }
            #[cfg(target_os = "macos")]
            {
                if load(
                    "cjk",
                    &[
                        "/System/Library/Fonts/Hiragino Sans GB.ttc",
                        "/System/Library/Fonts/STHeiti Light.ttc",
                    ],
                    0,
                ) {
                    normal.insert(0, "cjk".into());
                    strong.insert(0, "cjk".into());
                }
                if load("latin", &["/System/Library/Fonts/SFNS.ttf"], 0) {
                    normal.insert(0, "latin".into());
                    strong.insert(0, "latin".into());
                }
            }
            #[cfg(target_os = "android")]
            {
                if load(
                    "cjk",
                    &[
                        "/system/fonts/NotoSansCJK-Regular.ttc",
                        "/system/fonts/NotoSansCJKsc-Regular.otf",
                        "/system/fonts/DroidSansFallback.ttf",
                    ],
                    0,
                ) {
                    normal.insert(0, "cjk".into());
                    strong.insert(0, "cjk".into());
                }
                if load(
                    "latin",
                    &[
                        "/system/fonts/Roboto-Regular.ttf",
                        "/system/fonts/RobotoStatic-Regular.ttf",
                    ],
                    0,
                ) {
                    normal.insert(0, "latin".into());
                    strong.insert(0, "latin".into());
                }
                if load(
                    "strong",
                    &[
                        "/system/fonts/Roboto-Bold.ttf",
                        "/system/fonts/RobotoStatic-Bold.ttf",
                        "/system/fonts/Roboto-Medium.ttf",
                        "/system/fonts/RobotoStatic-Medium.ttf",
                    ],
                    0,
                ) {
                    strong.insert(0, "strong".into());
                }
            }
            #[cfg(not(any(windows, target_os = "android", target_os = "macos")))]
            if load(
                "cjk",
                &[
                    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
                    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
                ],
                0,
            ) {
                normal.insert(0, "cjk".into());
                strong.insert(0, "cjk".into());
            }
            fonts.families.insert(FontFamily::Proportional, normal);
            fonts
                .families
                .insert(FontFamily::Name("strong".into()), strong);
            fonts
        })
        .clone()
}
impl Default for Painter {
    fn default() -> Self {
        let ctx = e::Context::default();
        let definitions = fonts();
        let synthesize_bold =
            cfg!(target_os = "android") && !definitions.font_data.contains_key("strong");
        ctx.set_fonts(definitions);
        Self {
            ctx,
            images: HashMap::new(),
            failed: HashMap::new(),
            frame: 0,
            synthesize_bold,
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
// egui measures actual atlas glyphs, but a glyph cutoff can split a user-perceived
// character. Only repair such cutoffs. Path tabs intentionally scroll to the end.
fn label_layout(
    painter: &e::Painter,
    text: &str,
    font: FontId,
    color: Color,
    width: f32,
    tab_path: bool,
) -> Arc<e::Galley> {
    let mut job = e::text::LayoutJob::simple_singleline(text.to_owned(), font.clone(), color);
    if !tab_path {
        job.wrap = e::text::TextWrapping {
            max_width: width,
            max_rows: 1,
            break_anywhere: true,
            overflow_character: Some('…'),
        };
    }
    let galley = painter.layout_job(job);
    if !galley.elided || text.is_ascii() {
        return galley;
    }
    let Some(row) = galley.rows.first() else {
        return galley;
    };
    // One glyph per Unicode scalar, including the inserted ellipsis.
    let shown = row.glyphs.len().saturating_sub(1);
    let Some((cut, _)) = text.char_indices().nth(shown) else {
        return galley;
    };
    if cut == 0 {
        return galley;
    }
    let start = rh_ui::prev_grapheme_boundary(text, cut);
    if rh_ui::next_grapheme_boundary(text, start) == cut {
        return galley;
    }
    painter.layout_no_wrap(format!("{}…", &text[..start]), font, color)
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
        let output = self.ctx.run(raw, |ctx| {
            let panel = e::CentralPanel::default().frame(e::Frame::NONE);
            panel.show(ctx, |ui| {
                let mut clips = vec![screen];
                let mut painter = ui.painter().clone();
                let feedback = engine.desktop_feedback();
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
                                    e::Stroke::new(1., color(m, stroke)),
                                    e::StrokeKind::Inside,
                                );
                            }
                        }
                        Paint::Text(b, sz, key, text, align, bold) => {
                            let r = bounds(*b);
                            if !r.intersects(painter.clip_rect()) {
                                continue;
                            }
                            let family = if *bold {
                                FontFamily::Name("strong".into())
                            } else {
                                FontFamily::Proportional
                            };
                            let c = color(m, key);
                            let tab_path = *align == rhfiles_ui_kit::TAB_PATH;
                            let galley = label_layout(
                                &painter,
                                text,
                                FontId::new(*sz, family),
                                c,
                                b.w,
                                tab_path,
                            );
                            // The old label scrolled to scrollWidth and masked its
                            // first 12 pixels. Keep the original glyph order and shape.
                            let clipped_tab = tab_path && galley.size().x > r.width();
                            let x = match align {
                                _ if clipped_tab => r.right() - galley.size().x,
                                0 => r.center().x - galley.size().x / 2.,
                                1 => r.right() - galley.size().x,
                                _ => r.left(),
                            };
                            let pos = pos2(x, r.center().y - galley.size().y * 0.5);
                            let clipped = painter.with_clip_rect(r.intersect(painter.clip_rect()));
                            // Some Android images only ship the regular variable font.
                            // egui selects its default weight even for strong headings.
                            if *bold && self.synthesize_bold {
                                clipped.galley_with_override_text_color(
                                    pos + vec2(1. / scale.max(1.), 0.),
                                    galley.clone(),
                                    c.gamma_multiply(0.72),
                                );
                            }
                            clipped.galley(pos, galley, c);
                            if clipped_tab {
                                let bg = color(m, if key == "text" { "card" } else { "soft" });
                                let mut fade = e::Mesh::default();
                                let dx = (r.width() * 0.12).min(12.);
                                fade.colored_vertex(r.left_top(), bg);
                                fade.colored_vertex(r.left_bottom(), bg);
                                fade.colored_vertex(
                                    r.left_top() + vec2(dx, 0.),
                                    Color::TRANSPARENT,
                                );
                                fade.colored_vertex(
                                    r.left_bottom() + vec2(dx, 0.),
                                    Color::TRANSPARENT,
                                );
                                fade.indices.extend([0, 1, 2, 2, 1, 3]);
                                clipped.add(e::Shape::mesh(fade));
                            }
                        }
                        Paint::Icon(b, name, key) => {
                            crate::icons::draw(&painter, bounds(*b), name, color(m, key), m.dark)
                        }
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
            });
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
fn file_label_elision_preserves_complete_graphemes_and_path_tabs() {
    let ctx = e::Context::default();
    let mut broken_before = 0;
    for scale in [1.0, 1.5, 2.0] {
        ctx.set_pixels_per_point(scale);
        let _ = ctx.run(Default::default(), |ctx| {
            let p = ctx.debug_painter();
            let font = FontId::proportional(16.);
            for cluster in ["e\u{301}", "👩🏽‍💻", "🇨🇳", "✈️", "中文"] {
                let name = format!("a{cluster}123.txt");
                let full = label_layout(&p, &name, font.clone(), Color::WHITE, 500., false);
                assert!(!full.elided);
                assert_eq!(full.rows[0].text(), name);
                let tab = label_layout(&p, &name, font.clone(), Color::WHITE, 12., true);
                assert_eq!(tab.rows[0].text(), name);
                for width in 16..120 {
                    let mut raw = e::text::LayoutJob::simple_singleline(
                        name.clone(),
                        font.clone(),
                        Color::WHITE,
                    );
                    raw.wrap = e::text::TextWrapping {
                        max_width: width as f32,
                        max_rows: 1,
                        break_anywhere: true,
                        overflow_character: Some('…'),
                    };
                    let reference = p.layout_job(raw);
                    let old = reference.rows[0].text();
                    let result =
                        label_layout(&p, &name, font.clone(), Color::WHITE, width as f32, false);
                    let displayed = result.rows[0].text();
                    // Independent oracle: every scalar offset strictly within the
                    // fixture cluster is forbidden. Chinese ideographs are separate.
                    let split = cluster != "中文"
                        && old
                            .strip_suffix('…')
                            .is_some_and(|s| s.len() > 1 && s.len() < 1 + cluster.len());
                    if split {
                        broken_before += 1;
                        assert_eq!(displayed, "a…", "{name} at {width} / {scale}");
                    } else {
                        assert_eq!(displayed, old, "{name} at {width} / {scale}");
                    }
                }
            }
        });
    }
    assert!(broken_before > 0, "fixture never exercised a split cluster");
    println!("fixed {broken_before} clipped graphemes across 1560 width/scale/name cases");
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
