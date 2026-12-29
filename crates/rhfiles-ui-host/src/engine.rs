use crate::input::{Action, Capture, Input, Wheel};
use rhfiles_modules::{native, seed::Seed};
use rhfiles_ui_kit::*;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
};

static DESKTOP: Seed = Seed::new("ui-desktop", "rhfiles_ui_desktop");
static MOBILE: Seed = Seed::new("ui-mobile", "rhfiles_ui_mobile");
static FILES: Seed = Seed::new("ui-files", "rhfiles_ui_files");
static PANELS: Seed = Seed::new("ui-panels", "rhfiles_ui_panels");
fn component(id: &str) -> Result<&'static Seed, String> {
    match id {
        "desktop" => Ok(&DESKTOP),
        "mobile" => Ok(&MOBILE),
        "files" => Ok(&FILES),
        "presentation" | "preview" | "overlay" | "drawer" | "home" | "tool" => Ok(&PANELS),
        _ => Err(format!("Unknown workspace slot {id}")),
    }
}
pub trait Layout {
    fn compose(&self, r: &Request) -> Result<Scene, String>;
}
struct Generation(Option<Arc<native::Generation>>);
impl Layout for Generation {
    fn compose(&self, r: &Request) -> Result<Scene, String> {
        let factory = component(&r.slot.kind)?.for_generation(self.0.as_deref())?;
        let data = serde_json::to_vec(r).map_err(|e| e.to_string())?;
        // SAFETY: factory was resolved for this ABI by the signed generation or
        // the bundled seed. No pointer outlives this synchronous call.
        let response = unsafe { native::call(factory, LAYOUT, &data) };
        match response {
            Some(native::Reply::Json(bytes)) => {
                let scene: Scene =
                    serde_json::from_slice(&bytes).map_err(|e| format!("Scene decode: {e}"))?;
                scene.validate()?;
                Ok(scene)
            }
            Some(native::Reply::Error(message)) => Err(message),
            _ => Err(format!("{} did not implement {LAYOUT}", r.slot.kind)),
        }
    }
}
#[derive(Default, Deserialize, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Frame {
    pub schema: u16,
    pub session: String,
    pub sequence: u64,
    pub width: f32,
    pub height: f32,
    pub scale: f32,
    pub model: Option<Model>,
    pub pages: Vec<Page>,
    pub selections: Option<Vec<Vec<usize>>>,
    pub events: Vec<Input>,
    pub images: Vec<Bitmap>,
    pub inspect: bool,
}
#[derive(Default, Deserialize, Debug)]
pub struct Bitmap {
    pub key: String,
    pub data: String,
}
#[derive(Default, Deserialize, Debug)]
pub struct Page {
    pub pane: usize,
    pub epoch: String,
    pub start: usize,
    pub items: Vec<Row>,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub frame: u64,
    pub revision: u64,
    pub actions: Vec<Action>,
    pub scrolls: Vec<Scroll>,
    pub hits: Option<Vec<Hit>>,
    pub wants_tick: bool,
    pub cursor: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_drag: Option<(i64, usize, usize, usize)>,
    /// Input and painting, then surface acquisition and presentation, in microseconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_drag_us: Option<[u64; 2]>,
    pub backend: String,
    pub images: Vec<String>,
    pub panels: Vec<String>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Hit {
    pub id: String,
    pub rect: Bounds,
}
#[derive(Default)]
pub struct Engine {
    pub model: Model,
    pub scene: Scene,
    pub(crate) hits: Vec<Hit>,
    pub(crate) offsets: HashMap<String, f32>,
    pub(crate) captures: BTreeMap<i64, Capture>,
    pub(crate) velocity: BTreeMap<String, Wheel>,
    pub(crate) drawer: Option<(usize, f32)>,
    pub(crate) drawer_target: Option<f32>,
    pub(crate) pointer: Option<[f32; 2]>,
    pub(crate) layout_hover: Option<(String, f64)>,
    pub(crate) last_click: Option<(String, f64, f32, f32)>,
    pub(crate) last_time: f64,
    pub(crate) dirty: bool,
    pub(crate) actions: Vec<Action>,
    pub(crate) screen: Bounds,
    pub(crate) pages: [Option<Page>; 2],
    pub(crate) selection: [selection::Selection; 2],
    generation: Option<Arc<native::Generation>>,
    pub(crate) revision: u64,
    pub(crate) serial: u64,
    pub(crate) session: String,
    pub(crate) sequence: u64,
}
impl Frame {
    pub fn check(&self) -> Result<(), String> {
        if self.schema != SCHEMA
            || self.session.is_empty()
            || self.session.len() > 100
            || self.sequence == 0
            || !(1.0..=16384.).contains(&self.width)
            || !(1.0..=16384.).contains(&self.height)
            || !(0.25..=8.).contains(&self.scale)
            || self.width * self.height * self.scale.powi(2) > 48_000_000.
            || self.events.len() > 1024
            || self.pages.len() > 2
            || self.images.len() > 64
        {
            return Err("Unsupported viewport or workspace packet".into());
        }
        if let Some(m) = &self.model {
            m.validate()?;
        }
        if self
            .images
            .iter()
            .any(|b| b.key.len() > 256 || b.data.len() > 4 * 1024 * 1024)
            || self.images.iter().map(|b| b.data.len()).sum::<usize>() > 12 * 1024 * 1024
        {
            return Err("Workspace image batch too large".into());
        }
        Ok(())
    }
}
impl Engine {
    pub fn update(&mut self, frame: Frame) -> Result<Reply, String> {
        let generation = native::generation();
        let changed = match (&self.generation, &generation) {
            (Some(a), Some(b)) => !Arc::ptr_eq(a, b),
            (None, None) => false,
            _ => true,
        };
        if changed {
            self.dirty = true;
            self.captures.clear();
            self.last_click = None;
        }
        let result = self.update_with(frame, &Generation(generation.clone()));
        if result.is_ok() {
            self.generation = generation;
        }
        result
    }
    pub fn update_with(&mut self, frame: Frame, layout: &dyn Layout) -> Result<Reply, String> {
        frame.check()?;
        if frame.session != self.session {
            if frame.model.is_none() {
                return Err("Workspace needs a current snapshot".into());
            }
            *self = Self {
                session: frame.session.clone(),
                ..Self::default()
            };
        }
        if frame.sequence <= self.sequence {
            return Err("Out-of-order workspace frame".into());
        }
        self.sequence = frame.sequence;
        self.actions.clear();
        let screen = rect(0., 0., frame.width, frame.height);
        if screen != self.screen {
            self.screen = screen;
            self.captures.clear();
            self.velocity.clear();
            self.dirty = true;
        }
        if let Some(model) = frame.model {
            if model.presentation.is_some() != self.model.presentation.is_some() {
                self.captures.clear();
                self.velocity.clear();
                self.drawer = None;
                self.drawer_target = None;
                self.pointer = None;
                self.layout_hover = None;
                self.last_click = None;
            }
            for (i, p) in model.panes.iter().enumerate() {
                let changed = self
                    .model
                    .panes
                    .get(i)
                    .is_none_or(|old| old.epoch != p.epoch || old.layout != p.layout);
                let id = if p.tool.is_some() {
                    format!("tool:{i}")
                } else if p.home {
                    format!("home:{i}")
                } else {
                    format!("files:{i}")
                };
                if changed {
                    self.pages[i] = None;
                    self.selection[i].clear();
                    self.captures.retain(|_, c| c.pane != i);
                    self.last_click = None;
                    self.velocity.remove(&id);
                    self.offsets.remove(&id);
                    if self.drawer.is_some_and(|(pane, _)| pane == i) {
                        self.drawer = None;
                        self.drawer_target = None;
                    }
                }
                if let Some(value) = p.reset_scroll {
                    self.offsets.insert(id, value.max(0.));
                }
            }
            if model.panes.len() != self.model.panes.len() {
                self.captures.clear();
                self.velocity.clear();
                self.drawer = None;
                self.drawer_target = None;
                if model.panes.len() < 2 {
                    self.pages[1] = None
                }
            }
            if model
                .overlay
                .as_ref()
                .map(|o| (&o.title, &o.kind, &o.subtitle))
                != self
                    .model
                    .overlay
                    .as_ref()
                    .map(|o| (&o.title, &o.kind, &o.subtitle))
            {
                self.offsets.remove("overlay");
                self.captures.clear();
                self.velocity.clear();
                if model.overlay.is_none() {
                    self.offsets.remove("overlay-nav");
                }
            }
            self.model = model;
            self.dirty = true;
        }
        if let Some(sets) = frame.selections {
            for (i, indices) in sets.into_iter().take(self.model.panes.len()).enumerate() {
                let p = &self.model.panes[i];
                self.selection[i] = selection::Selection {
                    indices: indices.into_iter().filter(|j| *j < p.count).collect(),
                    anchor: p.anchor.filter(|j| *j < p.count),
                    focus: p.focus.filter(|j| *j < p.count),
                };
            }
        }
        for page in frame.pages {
            let Some(pane) = self.model.panes.get(page.pane) else {
                continue;
            };
            if page.epoch != pane.epoch {
                continue;
            }
            if page.items.len() > MAX_WINDOW
                || page.start.saturating_add(page.items.len()) > pane.count
                || page
                    .items
                    .iter()
                    .enumerate()
                    .any(|(j, row)| row.index != page.start + j)
            {
                return Err("Noncontiguous workspace page".into());
            }
            let i = page.pane;
            self.pages[i] = Some(page);
            self.dirty = true;
        }
        if self.dirty {
            self.compose(layout)?;
        }
        for event in frame.events {
            self.process(event);
        }
        if self.dirty {
            self.compose(layout)?;
        }
        self.serial += 1;
        let cursor = self
            .pointer
            .and_then(|[x, y]| self.hit(x, y))
            .map(|h| {
                if h.id == "resize:panes" && self.model.rows {
                    "row-resize"
                } else if h.id.starts_with("resize:") {
                    "col-resize"
                } else if h.id == "search" || h.id.starts_with("address:") {
                    "text"
                } else if h.id.starts_with("blank:") || h.id.starts_with("file:") {
                    "default"
                } else {
                    "pointer"
                }
            })
            .unwrap_or("default");
        Ok(Reply {
            frame: self.serial,
            revision: self.revision,
            actions: std::mem::take(&mut self.actions),
            scrolls: self.scene.scrolls.clone(),
            hits: frame.inspect.then(|| self.hits.clone()),
            file_drag: self.file_drag(),
            cursor: if self.dragging_tab() {
                "grabbing".into()
            } else {
                cursor.into()
            },
            wants_tick: self.layout_tip().is_some_and(|(_, _, ready)| !ready)
                || !self.velocity.is_empty()
                || self.drawer_target.is_some()
                || self.captures.values().any(|c| c.waiting()),
            panels: self
                .model
                .presentation
                .as_ref()
                .map(|p| {
                    let mut result = vec![p.kind.clone()];
                    if p.overlay {
                        result.extend(self.scene.slots.iter().map(|s| s.kind.clone()));
                    }
                    result
                })
                .unwrap_or_else(|| self.scene.slots.iter().map(|s| s.kind.clone()).collect()),
            ..Default::default()
        })
    }
    pub(crate) fn dragging_tab(&self) -> bool {
        self.captures.values().any(Capture::dragging_tab)
    }
    fn compose(&mut self, layout: &dyn Layout) -> Result<(), String> {
        let root = if self.model.presentation.as_ref().is_some_and(|p| !p.overlay) {
            "presentation"
        } else if self.model.phone {
            "mobile"
        } else {
            "desktop"
        };
        let mut request = Request {
            schema: SCHEMA,
            slot: Slot {
                kind: root.into(),
                pane: 0,
                rect: self.screen,
            },
            offset: *self.offsets.get("sidebar").unwrap_or(&0.),
            model: self.model.clone(),
            ..Default::default()
        };
        for (i, pane) in request.model.panes.iter_mut().enumerate() {
            for column in &mut pane.columns {
                if let Some(offset) = self.offsets.get(&format!("miller:{i}:{}", column.id)) {
                    column.offset = *offset;
                }
            }
        }
        let mut next = layout.compose(&request)?;
        if let Some((pane, progress)) = self.drawer {
            if let Some(p) = self.model.panes.get(pane) {
                next.slot("drawer", pane, p.viewport.unwrap_or(self.screen));
                request.drawer = progress;
            }
        }
        if self.model.presentation.as_ref().is_some_and(|p| p.overlay) {
            next.slot("presentation", self.model.active, self.screen);
        }
        if self.model.overlay.is_some() {
            if let Some(panel) = &mut request.model.overlay {
                if panel.kind == "settings" {
                    panel.x = *self.offsets.get("overlay-nav").unwrap_or(&0.);
                }
            }
            let safe = if self.model.phone {
                self.model
                    .panes
                    .iter()
                    .filter_map(|p| p.viewport)
                    .reduce(|a, b| {
                        let x = a.x.min(b.x);
                        let y = a.y.min(b.y);
                        rect(
                            x,
                            y,
                            a.right().max(b.right()) - x,
                            a.bottom().max(b.bottom()) - y,
                        )
                    })
                    .unwrap_or(self.screen)
            } else {
                self.screen
            };
            next.slot("overlay", self.model.active, safe);
        }
        let slots = next.slots.clone();
        for slot in slots {
            let i = slot.pane;
            if i >= request.model.panes.len() || slot.rect.w < 1. || slot.rect.h < 1. {
                continue;
            }
            let key = match slot.kind.as_str() {
                "preview" | "overlay" => slot.kind.clone(),
                name => format!("{name}:{i}"),
            };
            request.offset = *self.offsets.get(&key).unwrap_or(&0.);
            request.slot = slot;
            // WebView owns the actual cascading menu. Keep native dismissal and
            // inspection in the same coordinate system without painting a copy.
            #[cfg(windows)]
            if request.slot.kind == "overlay" {
                if let Some(p) = request
                    .model
                    .overlay
                    .as_ref()
                    .filter(|p| p.kind == "web-menu")
                {
                    next.hit(self.screen, "dismiss", -1.);
                    for area in &p.menu_rects {
                        // WebView shadows stop at the HWND clip. Paint the soft
                        // edge on the native background, outside the live panel.
                        for (pad, ink) in [(9., "#07193206"), (5., "#0719320a"), (2., "#07193212")]
                        {
                            let mut edge = area.pad(-pad);
                            edge.y += 2.;
                            next.round(edge, 11. + pad, ink, "");
                        }
                    }
                    for (item, area) in p.items.iter().zip(&p.item_rects) {
                        if !item.disabled {
                            next.hit(*area, &item.id, 0.);
                        }
                    }
                    continue;
                }
            }
            if request.slot.kind == "files" {
                if let Some(page) = &self.pages[i] {
                    request.items = page.items.clone();
                    if !self.model.phone {
                        let preview = self.live_selection(i);
                        let selected = preview.as_ref().unwrap_or(&self.selection[i]);
                        for row in &mut request.items {
                            row.selected = selected.indices.contains(&row.index);
                        }
                    }
                }
            }
            let layer = layout.compose(&request)?;
            request.items.clear();
            next.clip(request.slot.rect);
            next.merge(layer);
            next.end_clip();
        }
        if self.model.phone && !self.model.notice.is_empty() {
            let b = self.model.panes[self.model.active]
                .viewport
                .unwrap_or(self.screen);
            let w = (b.w - 22.).min(445.);
            let a = rect(b.cx() - w / 2., b.bottom() - 135., w, 42.);
            next.round(a, 14., "card", "border");
            next.center(a.pad(6.), &self.model.notice, 13., "text");
        }
        next.validate()?;
        self.offsets
            .retain(|id, _| !id.starts_with("miller:") || next.scrolls.iter().any(|s| s.id == *id));
        for s in &next.scrolls {
            self.offsets.insert(s.id.clone(), s.offset);
        }
        for p in &mut self.model.panes {
            p.reveal = None;
            p.reset_scroll = None;
            for c in &mut p.columns {
                c.reveal = None;
            }
        }
        let mut clip = vec![self.screen];
        let mut hits = vec![];
        for op in &next.draw {
            match op {
                Paint::Clip(b) => clip.push(clip.last().unwrap().intersect(*b)),
                Paint::EndClip => {
                    clip.pop();
                }
                Paint::Hit(b, id, _) => {
                    if id == "dismiss" && *b == self.screen {
                        hits.clear();
                    }
                    let rect = clip.last().unwrap().intersect(*b);
                    if rect.w > 0. && rect.h > 0. {
                        hits.push(Hit {
                            id: id.clone(),
                            rect,
                        });
                    }
                }
                _ => (),
            }
        }
        self.hits = hits;
        self.scene = next;
        self.revision += 1;
        self.dirty = false;
        Ok(())
    }
    pub(crate) fn hit(&self, x: f32, y: f32) -> Option<&Hit> {
        self.hits.iter().rev().find(|h| h.rect.has(x, y))
    }
    pub fn suspend(&mut self) {
        self.captures.clear();
        self.velocity.clear();
        self.drawer = None;
        self.drawer_target = None;
        self.last_click = None;
        self.pointer = None;
        self.layout_hover = None;
        self.dirty = true;
    }
}
