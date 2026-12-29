//! Native text uses rh_text for both measurement and hinted coverage. egui only
//! transports clipped, textured quads to the existing wgpu 24 render pass.
use egui::{pos2, vec2, Color32, ColorImage, Mesh, Painter, Rect, TextureHandle, TextureOptions};
use rh_ui::rh_text::{FontFamilyKind, ShapedTextResult, TextShapingEngine};
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
};

const UI: FontFamilyKind = FontFamilyKind::Ui;
const SIDE: usize = 512;

fn install_subset(engine: &mut TextShapingEngine) {
    // OFL and original copyright are in fonts/NotoSansSC.txt and the package NOTICE.
    engine
        .add_font_bytes_styled(
            "NotoSansSC-Subset",
            include_bytes!("../fonts/NotoSansSC-400.ttf").to_vec(),
            0,
            UI,
            400,
            true,
        )
        .expect("invalid bundled Noto Sans SC subset");
}

pub(crate) fn load_faces() -> TextShapingEngine {
    let mut engine = TextShapingEngine::new_empty();
    let mut add = |path: &str, name: &str, weight: u16, fallback: bool| {
        let Ok(bytes) = std::fs::read(path) else {
            return;
        };
        #[cfg(any(target_os = "android", target_os = "linux"))]
        let face = if name == "CJK" {
            let Some(face) = crate::cjk::simplified_face(&bytes) else {
                return;
            };
            face
        } else {
            0
        };
        #[cfg(not(any(target_os = "android", target_os = "linux")))]
        let face = 0;
        if let Err(err) = engine.add_font_bytes_styled(name, bytes, face, UI, weight, fallback) {
            eprintln!("RHFiles font {name}: {err}");
        }
    };
    #[cfg(windows)]
    {
        let root = std::env::var("WINDIR").unwrap_or_else(|_| "C:/Windows".into());
        for (file, name, weight, secondary) in [
            ("segoeui.ttf", "SegoeUI", 400, false),
            ("segoeuib.ttf", "SegoeUI-Bold", 700, false),
            ("msyh.ttc", "YaHei", 400, true),
            ("msyhbd.ttc", "YaHei-Bold", 700, true),
            ("simsun.ttc", "SimSun", 400, true),
            ("simsunb.ttf", "SimSun-ExtB", 400, true),
            ("SimsunExtG.ttf", "SimSun-ExtG", 400, true),
            ("seguisym.ttf", "SegoeUISymbol", 400, true),
            ("seguiemj.ttf", "SegoeUIEmoji", 400, true),
        ] {
            add(&format!("{root}/Fonts/{file}"), name, weight, secondary);
        }
    }
    #[cfg(target_os = "macos")]
    {
        add("/System/Library/Fonts/SFNS.ttf", "SF", 400, false);
        add(
            "/System/Library/Fonts/Hiragino Sans GB.ttc",
            "Hiragino",
            400,
            true,
        );
        add(
            "/System/Library/Fonts/STHeiti Light.ttc",
            "Heiti",
            400,
            true,
        );
    }
    #[cfg(target_os = "android")]
    {
        for file in [
            "Roboto-Regular.ttf",
            "RobotoStatic-Regular.ttf",
            "Roboto-Bold.ttf",
            "RobotoStatic-Bold.ttf",
        ] {
            add(
                &format!("/system/fonts/{file}"),
                file,
                if file.contains("Bold") { 700 } else { 400 },
                false,
            );
        }
        for file in [
            "NotoSansCJK-Regular.ttc",
            "NotoSansCJKsc-Regular.otf",
            "DroidSansFallback.ttf",
        ] {
            add(&format!("/system/fonts/{file}"), "CJK", 400, true);
        }
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "android")))]
    {
        add(
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "DejaVuSans",
            400,
            false,
        );
        add(
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "DejaVuSans-Bold",
            700,
            false,
        );
        add(
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
            "CJK",
            400,
            true,
        );
        add(
            "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
            "CJK",
            400,
            true,
        );
    }
    install_subset(&mut engine);
    // Reuse only the bundled font bytes on systems without all the native faces.
    let embedded = egui::FontDefinitions::default();
    for name in &embedded.families[&egui::FontFamily::Proportional] {
        let data = &embedded.font_data[name];
        let _ = engine.add_font_bytes_styled(name, data.font.to_vec(), data.index, UI, 400, true);
    }
    // Shared platform fallback discovery runs after the preset faces and
    // de-duplicates anything already installed above.
    engine.install_platform_fallbacks();
    engine.set_shape_cache_budget(if cfg!(target_os = "android") { 2 << 20 } else { 8 << 20 });
    if let Err(err) = engine.install_configured_fonts() {
        eprintln!("RHFiles font pack: {err}");
    }
    engine
}

#[derive(Clone, Copy, Eq, PartialEq, Hash)]
struct Key {
    face: usize,
    glyph: u32,
    ppem64: u32,
    weight: u16,
}

#[derive(Clone, Copy)]
struct Slot {
    page: usize,
    uv: Rect,
    origin: egui::Vec2,
    size: egui::Vec2,
    color: bool,
}

struct Page {
    tex: TextureHandle,
    image: ColorImage,
    x: usize,
    y: usize,
    row: usize,
    dirty: std::ops::Range<usize>,
    color: bool,
    options: TextureOptions,
}
impl Page {
    fn new(p: &Painter, color: bool) -> Self {
        let image = ColorImage::new([SIDE, SIDE], Color32::TRANSPARENT);
        let options = if color {
            TextureOptions::LINEAR
        } else {
            TextureOptions::NEAREST
        };
        let tex = p.ctx().load_texture(
            if color {
                "rh_text color"
            } else {
                "rh_text coverage"
            },
            image.clone(),
            options,
        );
        Self {
            tex,
            image,
            x: 1,
            y: 1,
            row: 0,
            dirty: SIDE..SIDE,
            color,
            options,
        }
    }
    fn reserve(&mut self, w: usize, h: usize) -> Option<[usize; 2]> {
        if self.x + w + 1 > SIDE {
            self.x = 1;
            self.y += self.row + 1;
            self.row = 0;
        }
        if self.y + h + 1 > SIDE {
            return None;
        }
        let at = [self.x, self.y];
        self.x += w + 1;
        self.row = self.row.max(h);
        self.dirty = self.dirty.start.min(self.y)..if self.dirty.is_empty() {
            self.y + h
        } else {
            self.dirty.end.max(self.y + h)
        };
        Some(at)
    }
    fn flush(&mut self) {
        if self.dirty.is_empty() {
            return;
        }
        let rows = std::mem::replace(&mut self.dirty, SIDE..SIDE);
        let image = ColorImage {
            size: [SIDE, rows.len()],
            pixels: self.image.pixels[rows.start * SIDE..rows.end * SIDE].to_vec(),
        };
        self.tex.set_partial([0, rows.start], image, self.options);
    }
}

pub(crate) struct Text {
    fonts: TextShapingEngine,
    pages: Vec<Page>,
    slots: HashMap<Key, Option<Slot>>,
}
impl Default for Text {
    fn default() -> Self {
        static SOURCE: OnceLock<Mutex<TextShapingEngine>> = OnceLock::new();
        let fonts = SOURCE
            .get_or_init(|| Mutex::new(load_faces()))
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .fork();
        Self {
            fonts,
            pages: Vec::new(),
            slots: HashMap::new(),
        }
    }
}
impl Text {
    pub(crate) fn begin(&mut self) {
        // Do not evict a page referenced by an earlier mesh in this frame.
        if self.pages.len() > 4 || self.slots.len() > 16384 {
            self.slots.clear();
            self.pages.clear();
        }
    }
    pub(crate) fn flush(&mut self) {
        for page in &mut self.pages {
            page.flush();
        }
    }

    fn layout(&self, text: &str, px: f32, weight: u16, width: f32, path: bool) -> ShapedTextResult {
        if path {
            self.fonts.shape_text_styled(text, px, UI, weight)
        } else {
            self.fonts.shape_ellipsized(text, px, UI, weight, width)
        }
    }

    fn drag_layout(&self, text: &str, px: f32, weight: u16, width: f32) -> ShapedTextResult {
        let shape = |s: &str| self.fonts.shape_text_styled(s, px, UI, weight);
        let full = shape(text);
        if full.total_advance_x <= width {
            return full;
        }
        let mut cuts = vec![0];
        let mut pos = 0;
        while pos < text.len() {
            pos = rh_ui::next_grapheme_boundary(text, pos);
            cuts.push(pos);
        }
        let count = cuts.len() - 1;
        let mut best = self.fonts.shape_ellipsized("…", px, UI, weight, width);
        let (mut lo, mut hi) = (1, count);
        while lo < hi {
            let keep = (lo + hi) / 2;
            let prefix = &text[..cuts[keep.div_ceil(2)]];
            let suffix = &text[cuts[count - keep / 2]..];
            let run = shape(&format!("{prefix}…{suffix}"));
            if run.total_advance_x <= width {
                best = run;
                lo = keep + 1;
            } else {
                hi = keep;
            }
        }
        best
    }

    fn lookup(&mut self, p: &Painter, key: Key) -> Option<Slot> {
        if let Some(cached) = self.slots.get(&key) {
            return *cached;
        }
        let slot = self.allocate(p, key);
        self.slots.insert(key, slot);
        slot
    }
    fn place(&mut self, p: &Painter, w: usize, h: usize, color: bool) -> Option<[usize; 3]> {
        if let Some(index) = self.pages.iter().rposition(|page| page.color == color) {
            if let Some([x, y]) = self.pages[index].reserve(w, h) {
                return Some([index, x, y]);
            }
        }
        let mut page = Page::new(p, color);
        let [x, y] = page.reserve(w, h)?;
        self.pages.push(page);
        Some([self.pages.len() - 1, x, y])
    }
    fn allocate(&mut self, p: &Painter, key: Key) -> Option<Slot> {
        let px = key.ppem64 as f32 / 64.;
        if let Some(glyph) = self
            .fonts
            .rasterize_color_rgba(key.face, key.glyph, px, key.weight)
        {
            let (w, h) = (glyph.width as usize, glyph.height as usize);
            if w + 2 <= SIDE
                && h + 2 <= SIDE
                && glyph.rgba.len() == w * h * 4
                && glyph.rgba.chunks_exact(4).any(|p| p[3] > 0)
            {
                if let Some([index, x, y]) = self.place(p, w, h, true) {
                    let page = &mut self.pages[index];
                    for (j, line) in glyph.rgba.chunks_exact(w * 4).enumerate() {
                        let start = (y + j) * SIDE + x;
                        for (out, src) in page.image.pixels[start..start + w]
                            .iter_mut()
                            .zip(line.chunks_exact(4))
                        {
                            // egui-wgpu multiplies the gamma-encoded texture RGB by the
                            // vertex color, so premultiply the straight sRGB color by
                            // alpha in that same gamma space.
                            let a = src[3] as u32;
                            let pm = |c: u8| ((c as u32 * a + 127) / 255) as u8;
                            *out = Color32::from_rgba_premultiplied(
                                pm(src[0]),
                                pm(src[1]),
                                pm(src[2]),
                                src[3],
                            );
                        }
                    }
                    let uv =
                        |x: usize, y: usize| pos2(x as f32 / SIDE as f32, y as f32 / SIDE as f32);
                    return Some(Slot {
                        page: index,
                        uv: Rect::from_min_max(uv(x, y), uv(x + w, y + h)),
                        origin: vec2(glyph.left_px as f32, -(glyph.top_px as f32)),
                        size: vec2(w as f32, h as f32),
                        color: true,
                    });
                }
            }
        }
        let bitmap = self
            .fonts
            .rasterize_hinted_coverage_r8(key.face, key.glyph, px, key.weight)
            .ok()?;
        let (w, h) = (bitmap.width as usize, bitmap.height as usize);
        if w + 2 > SIDE
            || h + 2 > SIDE
            || bitmap.alpha_r8.len() != w * h
            || !bitmap.alpha_r8.iter().any(|&v| v > 0)
        {
            return None;
        }
        let [index, x, y] = self.place(p, w, h, false)?;
        let page = &mut self.pages[index];
        for (j, line) in bitmap.alpha_r8.chunks_exact(w).enumerate() {
            let start = (y + j) * SIDE + x;
            for (out, &alpha) in page.image.pixels[start..start + w].iter_mut().zip(line) {
                // egui-wgpu multiplies gamma-encoded RGB by the vertex color.
                // Store the coverage unchanged in all four channels. Converting
                // linear white to sRGB here would brighten antialiased edges.
                *out = Color32::from_rgba_premultiplied(alpha, alpha, alpha, alpha);
            }
        }
        let uv = |x: usize, y: usize| pos2(x as f32 / SIDE as f32, y as f32 / SIDE as f32);
        Some(Slot {
            page: index,
            uv: Rect::from_min_max(uv(x, y), uv(x + w, y + h)),
            origin: vec2(bitmap.left_px as f32, -(bitmap.top_px as f32)),
            size: vec2(w as f32, h as f32),
            color: false,
        })
    }

    pub(crate) fn draw(
        &mut self,
        p: &Painter,
        r: Rect,
        text: &str,
        size: f32,
        color: Color32,
        align: i8,
        bold: bool,
    ) {
        if text.is_empty()
            || !r.is_positive()
            || !p.clip_rect().intersects(r)
            || !size.is_finite()
            || size <= 0.
        {
            return;
        }
        let scale = p.ctx().pixels_per_point();
        let ppem64 = (size * scale * 64.).round().clamp(384., 16384.) as u32;
        let px = ppem64 as f32 / 64.;
        let weight = if bold { 700 } else { 400 };
        let path = align == rhfiles_ui_kit::TAB_PATH;
        let run = if align == crate::input::DRAG_NAME {
            self.drag_layout(text, px, weight, r.width() * scale)
        } else {
            self.layout(text, px, weight, r.width() * scale, path)
        };
        let width = run.total_advance_x;
        let tail = path && width > r.width() * scale;
        let fade = tail.then(|| (r.left(), (r.width() * 0.12).min(12.)));
        let mut x = match align {
            _ if tail => r.right() * scale - width,
            0 => r.center().x * scale - width * 0.5,
            1 => r.right() * scale - width,
            _ => r.left() * scale,
        };
        let (a, d) = self
            .fonts
            .font_vertical_metrics_em(run.glyphs.first().map_or(0, |g| g.font_index));
        let baseline = (r.center().y * scale + (a + d) * px * 0.5).round();
        let clip = p.clip_rect().intersect(r);
        let painter = p.with_clip_rect(clip);
        let mut mesh = Mesh::default();
        for g in &run.glyphs {
            let origin = pos2((x + g.x_offset).round(), baseline - g.y_offset.round());
            x += g.x_advance;
            if origin.x + 2. * px < clip.left() * scale || origin.x - 2. * px > clip.right() * scale
            {
                continue;
            }
            let key = Key {
                face: g.font_index,
                glyph: g.glyph_id,
                ppem64,
                weight,
            };
            let Some(slot) = self.lookup(p, key) else {
                continue;
            };
            let id = self.pages[slot.page].tex.id();
            if mesh.texture_id != id {
                if !mesh.is_empty() {
                    painter.add(std::mem::take(&mut mesh));
                }
                mesh.texture_id = id;
            }
            let target = Rect::from_min_size((origin + slot.origin) / scale, slot.size / scale);
            if slot.color {
                // Color glyphs are already premultiplied in gamma space: only
                // scale them by the text alpha, never tint or synthesize bold.
                let a = color.a();
                add_glyph(
                    &mut mesh,
                    target,
                    slot.uv,
                    Color32::from_rgba_premultiplied(a, a, a, a),
                    fade,
                );
                continue;
            }
            if bold && !g.has_native_weight {
                add_glyph(
                    &mut mesh,
                    target.translate(vec2(1. / scale, 0.)),
                    slot.uv,
                    color.gamma_multiply(0.65),
                    fade,
                );
            }
            add_glyph(&mut mesh, target, slot.uv, color, fade);
        }
        if !mesh.is_empty() {
            painter.add(mesh);
        }
    }
}

// Fade only the glyph coverage. The title box can span the whole tab,
// including its stroke, highlight and the floating preview's shadow.
fn add_glyph(mesh: &mut Mesh, dst: Rect, uv: Rect, tint: Color32, fade: Option<(f32, f32)>) {
    let Some((left, width)) = fade.filter(|(l, w)| dst.left() < l + w) else {
        mesh.add_rect_with_uv(dst, uv, tint);
        return;
    };
    if dst.right() <= left || !dst.is_positive() {
        return;
    }
    let start = dst.left().max(left);
    let end = dst.right().min(left + width);
    let slice = |a, b| {
        let u = |x: f32| uv.left() + (x - dst.left()) / dst.width() * uv.width();
        (
            Rect::from_min_max(pos2(a, dst.top()), pos2(b, dst.bottom())),
            Rect::from_min_max(pos2(u(a), uv.top()), pos2(u(b), uv.bottom())),
        )
    };
    // Split a wide glyph exactly where opacity reaches one, preserving UVs.
    let (r, tex) = slice(start, end);
    let first = mesh.vertices.len();
    mesh.add_rect_with_uv(r, tex, tint);
    for v in &mut mesh.vertices[first..] {
        v.color = tint.gamma_multiply(((v.pos.x - left) / width).clamp(0., 1.));
    }
    if end < dst.right() {
        let (r, tex) = slice(end, dst.right());
        mesh.add_rect_with_uv(r, tex, tint);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipped_path_fades_only_glyphs_and_preserves_uvs() {
        let tint = Color32::from_rgba_premultiplied(100, 80, 40, 160);
        let uv = Rect::from_min_max(pos2(0., 0.), pos2(1., 1.));
        let mut mesh = Mesh::default();
        let rect = |a, b| Rect::from_min_max(pos2(a, 5.), pos2(b, 15.));
        add_glyph(&mut mesh, rect(0., 4.), uv, tint, Some((4., 12.)));
        assert!(mesh.is_empty());
        add_glyph(&mut mesh, rect(0., 32.), uv, tint, Some((4., 12.)));
        assert_eq!(mesh.vertices.len(), 8);
        for v in &mesh.vertices {
            assert!([4., 16., 32.].contains(&v.pos.x));
            assert_eq!(v.uv.x, v.pos.x / 32.);
            assert_eq!(
                v.color,
                if v.pos.x == 4. {
                    Color32::TRANSPARENT
                } else {
                    tint
                }
            );
        }
        mesh.clear();
        add_glyph(&mut mesh, rect(10., 16.), uv, tint, Some((4., 12.)));
        assert!(mesh
            .vertices
            .iter()
            .any(|v| v.pos.x == 10. && v.color == tint.gamma_multiply(0.5)));
        mesh.clear();
        add_glyph(&mut mesh, rect(0., 32.), uv, tint, None);
        assert_eq!(mesh.vertices.len(), 4);
        assert!(mesh.vertices.iter().all(|v| v.color == tint));
    }

    #[test]
    fn drag_name_elision_keeps_both_ends_and_complete_graphemes() {
        let t = Text::default();
        let name = "项目👩🏽‍💻_abcdefghijklmnopqrstuvwxyz_横版.png";
        for scale in [1., 1.25, 1.5, 2., 2.25] {
            let r = t.drag_layout(name, 13. * scale, 400, 140. * scale);
            assert!(r.total_advance_x <= 140. * scale);
            assert!(r.text.starts_with("项目") && r.text.ends_with(".png") && r.text.contains('…'));
            if r.text.contains('👩') {
                assert!(r.text.contains("👩🏽‍💻"));
            }
            assert_eq!(
                t.drag_layout(name, 13. * scale, 400, 600. * scale).text,
                name
            );
        }
    }
    #[test]
    fn file_label_elision_preserves_complete_graphemes_and_path_tabs() {
        let t = Text::default();
        let mut tested = 0;
        for scale in [1., 1.25, 1.5, 1.75, 2.] {
            for cluster in ["e\u{301}", "👩🏽‍💻", "🇨🇳", "✈️", "中文"] {
                let name = format!("a{cluster}123.txt");
                let px = 16. * scale;
                assert_eq!(t.layout(&name, px, 400, 500. * scale, false).text, name);
                assert_eq!(t.layout(&name, px, 400, 12. * scale, true).text, name);
                for width in 16..120 {
                    let w = width as f32 * scale;
                    let result = t.layout(&name, px, 400, w, false);
                    assert!(result.total_advance_x <= w + 0.001);
                    let shown = &result.text;
                    if !shown.is_empty() && shown != &name {
                        let prefix = shown.strip_suffix('…').expect("elided suffix");
                        assert!(name.starts_with(prefix));
                        if cluster != "中文" {
                            assert!(
                                prefix.len() <= 1 || prefix.len() >= 1 + cluster.len(),
                                "{name} at {width} / {scale}"
                            );
                        }
                    }
                    tested += 1;
                }
            }
        }
        assert_eq!(tested, 2600);
    }

    #[test]
    fn no_system_chinese_font_still_renders_file_labels_and_reports_unknowns() {
        let mut engine = TextShapingEngine::new_empty();
        install_subset(&mut engine);
        let sample = "路径阅读设置新建示范文字文件夹操作说明报告缩略图";
        let run = engine.shape_text_styled(sample, 13., UI, 400);
        assert_eq!(run.missing_glyph_count, 0);
        assert_eq!(run.glyphs.len(), sample.chars().count());
        for g in &run.glyphs {
            assert!(g.glyph_id > 0 && g.is_fallback);
            let bmp = engine
                .rasterize_hinted_coverage_r8(g.font_index, g.glyph_id, 13., 400)
                .unwrap();
            assert!(bmp.alpha_r8.iter().any(|&v| v >= 128));
        }
        assert!(
            engine
                .shape_text_styled("\u{10fffd}", 13., UI, 400)
                .missing_glyph_count
                > 0
        );
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires installed Windows CJK extension and emoji fonts"]
    fn windows_fallback_and_composition() {
        let mut fonts = load_faces();
        for s in [
            "路径",
            "设置",
            "𠀀",
            "𠮷",
            "é",
            "e\u{301}",
            "✈",
            "✈️",
            "👩🏽‍💻",
            "🇨🇳",
        ] {
            let run = fonts.shape_text_styled(s, 18., UI, 400);
            println!(
                "{s} missing={} faces={:?}",
                run.missing_glyph_count,
                run.glyphs
                    .iter()
                    .map(|g| (&g.font_name, g.glyph_id))
                    .collect::<Vec<_>>()
            );
            assert_eq!(run.missing_glyph_count, 0, "{s}");
            assert!(!run.glyphs.is_empty());
            if s == "𠀀" || s == "𠮷" {
                assert!(run.glyphs[0].is_cjk_fallback);
            }
            let mut painted = 0;
            for g in &run.glyphs {
                assert_ne!(g.glyph_id, 0, "{s}");
                if g.x_advance == 0. {
                    continue;
                }
                let bmp = fonts
                    .rasterize_hinted_coverage_r8(g.font_index, g.glyph_id, 18., 400)
                    .unwrap();
                assert!(bmp.alpha_r8.iter().any(|&v| v > 0), "{s}");
                painted += 1;
            }
            assert!(painted > 0, "{s}");
            if matches!(s, "e\u{301}" | "✈️" | "👩🏽‍💻") {
                assert_eq!(painted, 1, "{s}");
            }
        }
    }

    #[cfg(any(windows, target_os = "macos", target_os = "android"))]
    #[test]
    #[ignore = "requires installed system color emoji font"]
    fn system_color_emoji_rasterizes_straight_rgba() {
        let fonts = load_faces();
        for sample in ["😀", "👩🏽‍💻", "🇨🇳"] {
            let run = fonts.shape_text_styled(sample, 32., UI, 400);
            assert_eq!(run.missing_glyph_count, 0, "{sample}");
            let mut colored = 0;
            for g in &run.glyphs {
                if g.x_advance == 0. {
                    continue;
                }
                let glyph = fonts
                    .rasterize_color_rgba(g.font_index, g.glyph_id, 32., 400)
                    .unwrap_or_else(|| panic!("no color glyph for {sample}"));
                assert!(glyph.width > 0 && glyph.height > 0, "{sample}");
                assert_eq!(
                    glyph.rgba.len(),
                    glyph.width as usize * glyph.height as usize * 4,
                    "{sample}"
                );
                assert!(glyph.rgba.chunks_exact(4).any(|p| p[3] > 0), "{sample}");
                if glyph
                    .rgba
                    .chunks_exact(4)
                    .any(|p| p[3] > 0 && (p[0] != p[1] || p[1] != p[2]))
                {
                    colored += 1;
                }
            }
            assert!(colored > 0, "{sample} has no colored pixels");
        }
        // The renderer path must premultiply in gamma space and mark the slot
        // as color so it is neither tinted nor synthetically emboldened.
        let mut t = Text::default();
        let ctx = egui::Context::default();
        let _ = ctx.run(Default::default(), |ctx| {
            let p = ctx.debug_painter();
            let run = t.layout("😀", 32., 400, 100., false);
            let g = &run.glyphs[0];
            let key = Key {
                face: g.font_index,
                glyph: g.glyph_id,
                ppem64: 32 * 64,
                weight: 400,
            };
            let slot = t.lookup(&p, key).expect("color emoji slot");
            assert!(slot.color);
            let page = &t.pages[slot.page];
            assert!(page.color);
            let painted: Vec<_> = page.image.pixels.iter().filter(|p| p.a() > 0).collect();
            assert!(!painted.is_empty());
            assert!(painted
                .iter()
                .all(|p| p.r() <= p.a() && p.g() <= p.a() && p.b() <= p.a()));
            assert!(painted.iter().any(|p| p.r() != p.g() || p.g() != p.b()));
        });
    }

    #[test]
    fn cached_glyphs_survive_page_growth_and_keep_physical_size_and_weight() {
        let mut t = Text::default();
        let ctx = egui::Context::default();
        let _ = ctx.run(Default::default(), |ctx| {
            let p = ctx.debug_painter();
            let glyph = t.layout("文", 14., 400, 100., false).glyphs[0].clone();
            let key = Key {
                face: glyph.font_index,
                glyph: glyph.glyph_id,
                ppem64: 14 * 64,
                weight: 400,
            };
            let first = t.lookup(&p, key).unwrap();
            let original = t.pages[first.page].tex.id();
            for sz in 15..110 {
                t.lookup(
                    &p,
                    Key {
                        ppem64: sz * 64,
                        ..key
                    },
                )
                .unwrap();
            }
            assert!(t.pages.len() > 1);
            let again = t.lookup(&p, key).unwrap();
            assert_eq!(again.uv, first.uv);
            assert_eq!(t.pages[again.page].tex.id(), original);
            let count = t.slots.len();
            t.lookup(&p, Key { weight: 700, ..key }).unwrap();
            assert_eq!(t.slots.len(), count + 1);
            t.flush();
        });
    }
}
