//! Simple display vocabulary. Layout is owned by the provider; egui owns the GPU
//! textures, clipping, hit resolution and font atlas in the window process.
use crate::{Command, Slot, SCHEMA};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, Default, PartialEq)]
pub struct Bounds {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}
pub fn rect(x: f32, y: f32, w: f32, h: f32) -> Bounds {
    Bounds {
        x,
        y,
        w: w.max(0.),
        h: h.max(0.),
    }
}
impl Bounds {
    pub fn valid(self) -> bool {
        [self.x, self.y, self.w, self.h]
            .iter()
            .all(|v| v.is_finite() && v.abs() < 1e8)
            && self.w >= 0.
            && self.h >= 0.
    }
    pub fn right(self) -> f32 {
        self.x + self.w
    }
    pub fn bottom(self) -> f32 {
        self.y + self.h
    }
    pub fn cx(self) -> f32 {
        self.x + self.w / 2.
    }
    pub fn cy(self) -> f32 {
        self.y + self.h / 2.
    }
    pub fn has(self, x: f32, y: f32) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.bottom()
    }
    pub fn intersect(self, b: Self) -> Self {
        let x = self.x.max(b.x);
        let y = self.y.max(b.y);
        rect(
            x,
            y,
            self.right().min(b.right()) - x,
            self.bottom().min(b.bottom()) - y,
        )
    }
    pub fn pad(self, d: f32) -> Self {
        rect(self.x + d, self.y + d, self.w - d * 2., self.h - d * 2.)
    }
    pub fn inner(self, x: f32, y: f32, w: f32, h: f32) -> Self {
        rect(self.x + x, self.y + y, w, h)
    }
    pub fn square(self, s: f32) -> Self {
        rect(self.cx() - s / 2., self.cy() - s / 2., s, s)
    }
}
/// Paint::Text alignment for desktop paths. Keep the logical text order,
/// revealing its trailing edge only when the text exceeds the label bounds.
pub const TAB_PATH: i8 = -2;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Paint {
    Box(Bounds, f32, String, String),
    Text(Bounds, f32, String, String, i8, bool),
    Icon(Bounds, String, String),
    Image(Bounds, String, String),
    /// Output rect, opaque texture key, clockwise quarter turns, source UVs, opacity.
    Photo(Bounds, String, u8, Bounds, u8),
    Hit(Bounds, String, f32),
    Clip(Bounds),
    EndClip,
}
#[derive(Clone, Default, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Scroll {
    pub id: String,
    pub rect: Bounds,
    pub offset: f32,
    pub max: f32,
    pub thumb: Option<Bounds>,
    pub columns: usize,
    pub stride: f32,
    pub start: usize,
    pub end: usize,
}
/// A visible document layer supplied by a Cordis feature. No file or network
/// handles cross this boundary. The shell retains its accessible input tree.
#[derive(Clone, Default, Debug, Serialize, Deserialize)]
pub struct Presentation {
    pub kind: String,
    #[serde(default)]
    pub overlay: bool,
    pub draw: Vec<Paint>,
}
impl Presentation {
    pub fn validate(&self) -> Result<(), String> {
        if self.kind.is_empty()
            || self.kind.len() > 64
            || self.draw.len() > 16384
            || self.draw.iter().any(|p| match p {
                Paint::Text(_, size, _, text, _, _) => {
                    !(1.0..=256.0).contains(size) || text.len() > 32768
                }
                Paint::Box(_, r, _, _) => !(0.0..=8192.0).contains(r),
                Paint::Icon(_, id, _) | Paint::Image(_, id, _) => id.len() > 256,
                Paint::Hit(..) => true,
                _ => false,
            })
        {
            return Err("Invalid document primitives".into());
        }
        validate_draw(&self.draw)
    }
}
#[derive(Default, Debug, Serialize, Deserialize)]
pub struct Scene {
    pub schema: u16,
    pub draw: Vec<Paint>,
    pub slots: Vec<Slot>,
    pub scrolls: Vec<Scroll>,
}
impl Scene {
    pub fn new() -> Self {
        Self {
            schema: SCHEMA,
            ..Default::default()
        }
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.schema != SCHEMA
            || self.draw.len() > 100_000
            || self.slots.len() > 20
            || self.scrolls.len() > 24
        {
            return Err("Unsupported scene extent or version".into());
        }
        validate_draw(&self.draw)
    }
}
fn validate_draw(draw: &[Paint]) -> Result<(), String> {
    let mut depth = 0;
    for op in draw {
        let b = match op {
            Paint::Box(b, ..)
            | Paint::Text(b, ..)
            | Paint::Icon(b, ..)
            | Paint::Hit(b, ..)
            | Paint::Image(b, ..) => b,
            Paint::Photo(b, key, turns, uv, _) => {
                if *turns > 3
                    || key.len() > 256
                    || !key.starts_with("photo:")
                    || !uv.valid()
                    || uv.x < 0.
                    || uv.y < 0.
                    || uv.right() > 1.00001
                    || uv.bottom() > 1.00001
                {
                    return Err("Invalid photo tile".into());
                }
                b
            }
            Paint::Clip(b) => {
                depth += 1;
                b
            }
            Paint::EndClip => {
                if depth == 0 {
                    return Err("Unmatched scene clip".into());
                }
                depth -= 1;
                continue;
            }
        };
        if !b.valid() || depth > 16 {
            return Err("Invalid workspace rectangle".into());
        }
    }
    if depth != 0 {
        return Err("Unclosed scene clip".into());
    }
    Ok(())
}
impl Scene {
    pub fn merge(&mut self, mut other: Self) {
        self.draw.append(&mut other.draw);
        self.scrolls.append(&mut other.scrolls);
        self.slots.append(&mut other.slots);
    }
    pub fn slot(&mut self, kind: &str, pane: usize, rect: Bounds) {
        self.slots.push(Slot {
            kind: kind.to_owned(),
            pane,
            rect,
        });
    }
    pub fn fill(&mut self, b: Bounds, color: &str) {
        self.round(b, 0., color, "")
    }
    pub fn round(&mut self, b: Bounds, r: f32, fill: &str, edge: &str) {
        if b.w > 0. && b.h > 0. {
            self.draw.push(Paint::Box(b, r, fill.into(), edge.into()));
        }
    }
    pub fn text(&mut self, b: Bounds, s: &str, sz: f32, color: &str, align: i8, strong: bool) {
        if b.w > 0. && b.h > 0. && !s.is_empty() {
            self.draw
                .push(Paint::Text(b, sz, color.into(), s.into(), align, strong))
        }
    }
    pub fn left(&mut self, b: Bounds, s: &str, sz: f32, color: &str) {
        self.text(b, s, sz, color, -1, false)
    }
    pub fn center(&mut self, b: Bounds, s: &str, sz: f32, color: &str) {
        self.text(b, s, sz, color, 0, false)
    }
    pub fn icon(&mut self, b: Bounds, icon: &str, color: &str) {
        if !icon.is_empty() && b.w > 0. && b.h > 0. {
            // Built into each provider. Reuse the existing image packet and
            // retain a native fallback during asynchronous icon rasterization.
            if icon.starts_with("glyph:") {
                self.image(b, icon, icon.rsplit(':').next().unwrap_or("file"));
            } else {
                self.draw.push(Paint::Icon(b, icon.into(), color.into()))
            }
        }
    }
    pub fn image(&mut self, b: Bounds, id: &str, fallback: &str) {
        self.draw.push(Paint::Image(b, id.into(), fallback.into()))
    }
    pub fn hit(&mut self, b: Bounds, id: impl Into<String>, radius: f32) {
        let id = id.into();
        if !id.is_empty() && b.w > 0. && b.h > 0. {
            self.draw.push(Paint::Hit(b, id, radius))
        }
    }
    pub fn clip(&mut self, b: Bounds) {
        self.draw.push(Paint::Clip(b))
    }
    pub fn end_clip(&mut self) {
        self.draw.push(Paint::EndClip)
    }
    pub fn button(&mut self, b: Bounds, c: &Command, caption: bool) {
        if c.selected {
            self.round(b, 7., "selected", "")
        }
        if !c.disabled {
            self.hit(b, &c.id, 7.)
        }
        let color = if c.disabled {
            "dim"
        } else if c.selected {
            "accent"
        } else if c.color.is_empty() {
            "sub"
        } else {
            &c.color
        };
        if caption {
            let mut start = 9.;
            if !c.icon.is_empty() {
                self.icon(b.inner(start, 0., 15., b.h).square(15.), &c.icon, color);
                start += 21.;
            }
            self.left(
                b.inner(start, 0., b.w - start - 5., b.h),
                &c.title,
                12.5,
                color,
            );
        } else {
            self.icon(b.square(16.), &c.icon, color)
        }
    }
    pub fn scroll(&mut self, mut region: Scroll, phone: bool) {
        let b = region.rect;
        region.offset = region.offset.clamp(0., region.max.max(0.));
        if region.max > 0. && b.h > 0. {
            let files = phone && region.id.starts_with("files:") && b.h > 88.;
            let gap = if files { 12. } else { 0. };
            let track = b.h - gap * 2.;
            let height = (track * b.h / (region.max + b.h))
                .max(if phone { 42. } else { 27. })
                .min(track * 0.9);
            let y = b.y + gap + region.offset / region.max * (track - height);
            let thumb = rect(
                b.right()
                    - if files {
                        24.
                    } else if phone {
                        9.
                    } else {
                        6.
                    },
                y,
                if files {
                    10.
                } else if phone {
                    6.
                } else {
                    4.
                },
                height,
            );
            self.round(
                thumb,
                if files { 5. } else { 3. },
                if files {
                    "#8ba1ed"
                } else if phone {
                    "accent"
                } else {
                    "scroll"
                },
                "",
            );
            region.thumb = Some(thumb);
        }
        self.scrolls.push(region)
    }
}
/// Measure logical advance for tab and breadcrumb allocation only. Text itself
/// is shaped and elided using the actual loaded font in the renderer.
pub fn advance(text: &str, sz: f32) -> f32 {
    text.chars()
        .take(256)
        .map(|c| {
            if c.is_ascii() {
                if "iIl., /".contains(c) {
                    0.32
                } else {
                    0.58
                }
            } else {
                1.0
            }
        })
        .sum::<f32>()
        * sz
}
#[cfg(test)]
mod photo_protocol {
    use super::*;
    #[test]
    fn document_is_draw_only_and_checks_source_bounds() {
        let uv = rect(0., 0., 1., 1.);
        let tile = |turns, source| {
            Paint::Photo(
                rect(-3., 20., 300., 400.),
                "photo:sample".into(),
                turns,
                source,
                255,
            )
        };
        let test = |draw| {
            Presentation {
                kind: "image-viewer".into(),
                overlay: false,
                draw,
            }
            .validate()
        };
        assert!(test(vec![Paint::Clip(uv), tile(3, uv), Paint::EndClip]).is_ok());
        assert!(test(vec![tile(4, uv)]).is_err());
        assert!(test(vec![tile(0, rect(0.1, 0., 1., 1.))]).is_err());
        assert!(test(vec![Paint::Hit(uv, "click".into(), 1.)]).is_err());
        assert!(test(vec![Paint::Clip(uv), tile(1, uv)]).is_err());
    }
}
