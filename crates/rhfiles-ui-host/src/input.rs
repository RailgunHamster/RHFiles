//! Pointer capture is per finger, never global. A view revision can invalidate a
//! capture but can never retarget the pointer-up to a new filename.
mod desktop;

/// Local paint alignment for filenames, retaining both ends on overflow.
pub(crate) const DRAG_NAME: i8 = -3;

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct DragList {
    start: usize,
    total: usize,
    items: Vec<(String, String, String)>,
}
use crate::engine::{Engine, Hit};
use rhfiles_ui_kit::Scroll;
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, Deserialize, Debug)]
#[serde(default, rename_all = "camelCase")]
pub struct Input {
    pub kind: String,
    pub x: f32,
    pub y: f32,
    pub pointer: i64,
    pub time: f64,
    pub button: i32,
    pub touch: bool,
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
    pub delta: f32,
    pub key: String,
    pub(crate) list: Option<DragList>,
    pub id: String,
    pub pane: usize,
}
#[derive(Default, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    pub id: String,
    pub kind: String,
    pub epoch: String,
    pub pane: usize,
    pub x: f32,
    pub y: f32,
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
    pub target: String,
    pub indices: Option<Vec<usize>>,
    pub anchor: Option<usize>,
    pub focus: Option<usize>,
}
#[derive(Clone, Debug)]
pub(crate) struct Wheel {
    speed: f32,
}
#[derive(Clone, Debug, PartialEq)]
enum Mode {
    Pending,
    Scroll,
    Thumb,
    Drawer,
    Drag,
    Marquee,
    Done,
}
#[derive(Clone, Debug)]
pub(crate) struct Capture {
    pub pane: usize,
    hit: String,
    mode: Mode,
    start: Input,
    last: Input,
    region: Option<Scroll>,
    speed: f32,
    drawer_start: f32,
    drag_label: Option<(String, String)>,
    expanded: Option<DragList>,
}
impl Capture {
    pub(crate) fn dragging_tab(&self) -> bool {
        self.mode == Mode::Drag && self.hit.starts_with("tab:") && !self.start.touch
    }
    fn toolbar_press(&self) -> bool {
        !self.start.touch && self.start.button == 0 && self.hit.starts_with("toolbar:")
    }
    pub fn waiting(&self) -> bool {
        self.mode == Mode::Pending
            && self.start.touch
            && (self.hit.starts_with("file:") || self.hit.starts_with("side:"))
    }
}
impl Engine {
    // Capture keeps the initial position for drag deltas. Paint feedback on the
    // current thumb instead, even if the finger has moved outside the rail.
    pub(crate) fn held_thumb_at(&self, x: f32, y: f32) -> bool {
        self.captures.values().any(|capture| {
            capture.mode == Mode::Thumb
                && capture.region.as_ref().is_some_and(|region| {
                    self.scene.scrolls.iter().any(|current| {
                        current.id == region.id && current.thumb.is_some_and(|t| t.has(x, y))
                    })
                })
        })
    }
    fn pane_at(&self, x: f32, y: f32) -> usize {
        self.scene
            .slots
            .iter()
            .find(|s| matches!(s.kind.as_str(), "files" | "home") && s.rect.has(x, y))
            .map(|s| s.pane)
            .or_else(|| {
                self.model
                    .panes
                    .iter()
                    .position(|p| p.viewport.is_some_and(|b| b.has(x, y)))
            })
            .unwrap_or(self.model.active)
    }
    fn region(&self, x: f32, y: f32) -> Option<Scroll> {
        self.scene
            .scrolls
            .iter()
            .rev()
            .find(|r| {
                r.rect.has(x, y)
                    && (self.model.overlay.is_none() || r.id == "overlay" || r.id == "overlay-nav")
                    && (self.drawer.is_none() || r.id.starts_with("drawer:"))
            })
            .cloned()
    }
    fn set_scroll(&mut self, region: &Scroll, offset: f32) -> bool {
        let offset = offset.clamp(0., region.max);
        if !offset.is_finite() {
            return false;
        }
        let last = self.offsets.insert(region.id.clone(), offset).unwrap_or(0.);
        let moved = (offset - last).abs() > 0.01;
        self.dirty |= moved;
        moved
    }
    fn scroll(&mut self, r: &Scroll, delta: f32) -> bool {
        let current = *self.offsets.get(&r.id).unwrap_or(&r.offset);
        self.set_scroll(r, current + delta)
    }
    fn action(&mut self, id: &str, kind: &str, e: &Input, pane: usize, target: String) {
        if id.is_empty() || id == "shield" {
            return;
        }
        let Some(p) = self.model.panes.get(pane) else {
            return;
        };
        let mut a = Action {
            id: id.into(),
            kind: kind.into(),
            epoch: p.epoch.clone(),
            pane,
            x: e.x,
            y: e.y,
            ctrl: e.ctrl,
            shift: e.shift,
            alt: e.alt,
            target,
            ..Default::default()
        };
        if id.starts_with("file:") && matches!(kind, "click" | "context" | "hold") {
            if let Some(index) = id.split(':').nth(2).and_then(|v| v.parse::<usize>().ok()) {
                let sel = &mut self.selection[pane];
                if self.model.phone && kind == "click" && sel.indices.is_empty() {
                    a.kind = "open".into();
                } else if kind == "context" {
                    sel.context(index, p.count);
                } else {
                    sel.click(index, p.count, e.ctrl || self.model.phone, e.shift);
                }
                if a.kind != "open" {
                    if !self.model.phone {
                        self.dirty = true;
                    }
                    a.indices = Some(sel.indices.iter().copied().collect());
                    a.focus = sel.focus;
                    a.anchor = sel.anchor;
                }
            }
        }
        self.actions.push(a)
    }
    fn trigger(&mut self, id: &str, e: &Input, pane: usize) {
        if id.ends_with(":btn-menu") && self.model.phone {
            self.drawer = Some((pane, 0.));
            self.drawer_target = Some(1.);
            self.dirty = true;
            return;
        }
        if id.starts_with("drawer-close:") {
            self.drawer_target = Some(0.);
            return;
        }
        if id == "shield" {
            return;
        }
        if self.drawer.is_some() {
            self.drawer = None;
            self.drawer_target = None;
            self.dirty = true;
        }
        let kind = if e.button == 2 {
            "context"
        } else if e.button == 1 {
            "middle"
        } else if !self.model.phone
            && (id.starts_with("file:") || id.starts_with("column:"))
            && self.last_click.as_ref().is_some_and(|(k, t, x, y)| {
                k == id
                    && (0.0..=420.).contains(&(e.time - t))
                    && (x - e.x).abs() <= 5.
                    && (y - e.y).abs() <= 5.
            })
        {
            "open"
        } else {
            "click"
        };
        self.last_click = if kind == "click" {
            Some((id.into(), e.time, e.x, e.y))
        } else {
            None
        };
        self.action(id, kind, e, pane, String::new());
    }
    fn navigate(&mut self, e: &Input) {
        let i = self.model.active;
        if e.key == "Escape"
            && !self.model.phone
            && self
                .captures
                .values()
                .any(|c| matches!(c.mode, Mode::Drag | Mode::Marquee))
        {
            self.captures.clear();
            self.last_click = None;
            self.dirty = true;
            return;
        }
        if e.key == "Escape" && self.drawer.is_some() {
            self.drawer_target = Some(0.);
            return;
        }
        if e.key == "Escape" && self.model.overlay.is_some() {
            self.action("dismiss", "click", e, i, String::new());
            return;
        }
        if self.model.overlay.is_some() {
            return;
        }
        let Some(r) = self
            .scene
            .scrolls
            .iter()
            .find(|s| s.id == format!("files:{i}"))
            .cloned()
        else {
            return;
        };
        let count = self.model.panes[i].count;
        let sel = &mut self.selection[i];
        let Some(idx) = sel.jump(
            &e.key,
            count,
            r.columns,
            (r.rect.h / r.stride.max(1.)).floor() as usize,
            e.ctrl,
            e.shift,
        ) else {
            return;
        };
        let a = Action {
            id: format!("selection:{i}"),
            kind: "keyboard".into(),
            pane: i,
            epoch: self.model.panes[i].epoch.clone(),
            indices: Some(sel.indices.iter().copied().collect()),
            focus: sel.focus,
            anchor: sel.anchor,
            ..Default::default()
        };
        self.actions.push(a);
        self.model.panes[i].reveal = Some(idx);
        self.dirty = true;
    }
    fn tick(&mut self, e: &Input) {
        let dt = if self.last_time == 0. {
            16.
        } else {
            (e.time - self.last_time).clamp(1., 48.) as f32
        };
        if let (Some((i, v)), Some(t)) = (self.drawer, self.drawer_target) {
            let next = if (v - t).abs() < 0.012 {
                t
            } else {
                v + (t - v) * (1. - (-dt / 52.).exp())
            };
            self.drawer = if next == 0. { None } else { Some((i, next)) };
            if next == t {
                self.drawer_target = None
            }
            self.dirty = true;
        }
        for (id, mut v) in std::mem::take(&mut self.velocity) {
            let Some(region) = self.scene.scrolls.iter().find(|s| s.id == id).cloned() else {
                continue;
            };
            let decay = (-dt / 185.).exp();
            let delta = v.speed * 185. * (1. - decay);
            v.speed *= decay;
            if self.scroll(&region, delta) && v.speed.abs() > 0.036 {
                self.velocity.insert(id, v);
            }
        }
        let mut holds = vec![];
        for c in self.captures.values_mut() {
            if c.waiting() && e.time - c.start.time > 455. {
                c.mode = Mode::Done;
                if c.hit.starts_with("file:") || c.hit.starts_with("side:") {
                    holds.push((c.hit.clone(), c.last.clone(), c.pane))
                } else {
                    c.mode = Mode::Pending;
                }
            }
        }
        for (id, event, i) in holds {
            self.action(&id, "hold", &event, i, String::new());
        }
    }
    fn begin(&mut self, e: &Input, hit: Option<Hit>) {
        if self.captures.len() >= 16 {
            return;
        }
        let pane = self.pane_at(e.x, e.y);
        let region = self.region(e.x, e.y);
        let mut mode = Mode::Pending;
        if let Some(r) = &region {
            self.velocity.remove(&r.id);
            if let Some(t) = r.thumb {
                let zone = if self.model.phone { 22. } else { 8. };
                if e.x >= t.x - zone && e.y >= t.y - 5. && e.y <= t.bottom() + 5. {
                    mode = Mode::Thumb;
                }
            }
        }
        let id = hit.map(|h| h.id).unwrap_or_default();
        // A tab header may be outside the files viewport of an inactive split.
        let pane = if id.starts_with("tab:") {
            self.model
                .panes
                .iter()
                .position(|p| p.tabs.iter().any(|t| t.id == id))
                .unwrap_or(pane)
        } else {
            pane
        };
        self.captures.insert(
            e.pointer,
            Capture {
                hit: id,
                pane,
                region,
                mode,
                start: e.clone(),
                last: e.clone(),
                speed: 0.,
                drag_label: None,
                expanded: None,
                drawer_start: self
                    .drawer
                    .filter(|(i, _)| *i == pane)
                    .map(|(_, x)| x)
                    .unwrap_or(0.),
            },
        );
    }
    fn moved(&mut self, c: &mut Capture, e: &Input) {
        let dx = e.x - c.start.x;
        let dy = e.y - c.start.y;
        // A mouse can still be moving when the button goes down. Keep a
        // toolbar press armed only while it stays on the original command.
        if c.mode == Mode::Pending && c.toolbar_press() {
            if !self.hit(e.x, e.y).is_some_and(|h| h.id == c.hit) {
                c.mode = Mode::Done;
            }
            c.last = e.clone();
            return;
        }
        let was_pending = c.mode == Mode::Pending;
        if c.mode == Mode::Pending && dx.hypot(dy) > if e.touch { 9. } else { 5. } {
            c.mode = if self.model.phone
                && self.model.overlay.is_none()
                && dx.abs() > dy.abs() * 1.45
                && (dx > 0. || c.drawer_start > 0.)
            {
                Mode::Drawer
            } else if e.touch && c.region.is_some() && dy.abs() > dx.abs() {
                Mode::Scroll
            } else if self.is_marquee_start(c) {
                Mode::Marquee
            } else if !e.touch && c.start.button != 0 {
                Mode::Done
            } else if c.hit.starts_with("resize:")
                || c.hit.starts_with("tab:")
                || c.hit.starts_with("file:")
                || c.hit.starts_with("blank:")
                || c.hit.starts_with("side:")
            {
                Mode::Drag
            } else {
                Mode::Done
            };
        }
        match c.mode {
            Mode::Thumb => {
                if let Some(r) = &c.region {
                    if let Some(t) = r.thumb {
                        let track = (r.rect.h - t.h).max(1.);
                        self.set_scroll(r, r.offset + dy / track * r.max);
                    }
                }
            }
            Mode::Scroll => {
                if let Some(r) = &c.region {
                    // Account for all movement before the drag crossed touch slop,
                    // even if WebView combined several samples into this frame.
                    let from = if was_pending { &c.start } else { &c.last };
                    let delta = from.y - e.y;
                    let dt = (e.time - from.time).clamp(4., 1000.) as f32;
                    let blend = if was_pending {
                        1.
                    } else {
                        1. - (-dt / 32.).exp()
                    };
                    let speed = (delta / dt).clamp(-4.5, 4.5);
                    c.speed += (speed - c.speed) * blend;
                    self.scroll(r, delta);
                }
            }
            Mode::Drawer => {
                let w = self.model.panes[c.pane].viewport.unwrap_or(self.screen).w;
                self.drawer_target = None;
                self.drawer = Some((
                    c.pane,
                    (c.drawer_start + dx / (w * 0.84).clamp(1., 335.)).clamp(0., 1.),
                ));
                self.dirty = true;
            }
            Mode::Marquee => {
                self.last_click = None;
                self.dirty = true;
            }
            Mode::Drag if c.dragging_files() && was_pending => {
                self.last_click = None;
                self.dirty = true;
                c.drag_label = self.pages[c.pane]
                    .as_ref()
                    .and_then(|p| p.items.iter().find(|r| Some(r.index) == c.row()))
                    .map(|r| {
                        (
                            r.name.clone(),
                            if r.folder {
                                "folder".into()
                            } else {
                                r.icon.clone()
                            },
                        )
                    });
            }
            Mode::Drag if c.hit.starts_with("resize:") => {
                self.action(&c.hit, "drag", e, c.pane, String::new())
            }
            _ => {}
        }
        c.last = e.clone();
    }
    fn finish(&mut self, c: Capture, e: &Input, over: &str) {
        match c.mode {
            Mode::Pending
                if c.hit == over
                    && (c.toolbar_press()
                        || (e.x - c.start.x).hypot(e.y - c.start.y)
                            <= if e.touch { 10. } else { 6. }) =>
            {
                self.trigger(over, e, c.pane)
            }
            Mode::Drawer => {
                if let Some((_, v)) = self.drawer {
                    self.drawer_target = Some(if c.drawer_start > 0.5 {
                        if v < 0.8 {
                            0.
                        } else {
                            1.
                        }
                    } else if v >= 0.2 {
                        1.
                    } else {
                        0.
                    })
                }
            }
            Mode::Scroll => {
                if let Some(r) = c.region {
                    if e.time - c.last.time < 95. && c.speed.abs() > 0.15 {
                        self.velocity.insert(r.id, Wheel { speed: c.speed });
                    }
                }
            }
            Mode::Marquee => self.commit_band(&c, e),
            Mode::Drag
                if c.hit.starts_with("file:")
                    && e.touch
                    && e.x - c.start.x < -45.
                    && (e.y - c.start.y).abs() < 24. =>
            {
                self.action(&c.hit, "swipe", e, c.pane, String::new());
            }
            Mode::Drag if c.hit.starts_with("tab:") && !self.model.phone && !e.touch => {
                if !self.screen.has(e.x, e.y) {
                    self.action(&c.hit, "detach", e, c.pane, String::new());
                } else if let Some((target, _, _)) = self.tab_destination(&c, e) {
                    let id = target.to_owned();
                    self.action(&c.hit, "drop", e, c.pane, id);
                }
            }
            Mode::Drag if !over.is_empty() => {
                self.action(&c.hit, "drop", e, c.pane, over.to_owned())
            }
            _ => {}
        }
    }
    pub(crate) fn process(&mut self, mut e: Input) {
        // A frame callback can be older than the last coalesced touch sample.
        e.time = e.time.max(self.last_time);
        let over = self.hit(e.x, e.y).cloned();
        if e.kind == "move" && !self.model.phone && !e.touch && self.captures.is_empty() {
            let target = over.as_ref().filter(|h| h.id.starts_with("layout:"));
            if target.map(|h| &h.id) != self.layout_hover.as_ref().map(|v| &v.0) {
                self.layout_hover = target.map(|h| (h.id.clone(), e.time));
            }
        } else if e.kind != "tick" {
            self.layout_hover = None;
        }
        match e.kind.as_str() {
            "down" => {
                self.pointer = Some([e.x, e.y]);
                self.begin(&e, over);
            }
            "move" => {
                self.pointer = Some([e.x, e.y]);
                if let Some(mut c) = self.captures.remove(&e.pointer) {
                    self.moved(&mut c, &e);
                    self.captures.insert(e.pointer, c);
                }
            }
            "up" => {
                self.pointer = (!e.touch).then_some([e.x, e.y]);
                if let Some(mut c) = self.captures.remove(&e.pointer) {
                    // The last touch position can be delivered only on pointerup.
                    if e.touch
                        && matches!(c.mode, Mode::Pending | Mode::Scroll | Mode::Thumb)
                        && (e.y - c.last.y).abs() > 0.5
                    {
                        self.moved(&mut c, &e);
                    }
                    if !self.model.phone
                        && !e.touch
                        && c.mode == Mode::Pending
                        && (c.hit.starts_with("file:")
                            || c.hit.starts_with("blank:")
                            || c.hit.starts_with("tab:"))
                    {
                        self.moved(&mut c, &e);
                    }
                    if c.dragging_files() {
                        self.dirty = true;
                    }
                    self.finish(c, &e, over.as_ref().map_or("", |v| v.id.as_str()));
                }
            }
            "dragList" | "dragModifier" => {
                if let Some(c) = self
                    .captures
                    .get_mut(&e.pointer)
                    .filter(|c| c.dragging_files())
                {
                    if e.kind == "dragModifier" {
                        c.last.ctrl = e.ctrl;
                    } else {
                        let sel = &self.selection[c.pane].indices;
                        let count = if c.row().is_some_and(|i| sel.contains(&i)) {
                            sel.len()
                        } else {
                            1
                        };
                        c.expanded = e.list.filter(|list| {
                            list.total == count
                                && list.items.len() <= 20
                                && list.start < count
                                && list.items.len() <= count - list.start
                                && (count == 1 || !list.items.is_empty())
                        });
                    }
                }
            }
            "wheel" => {
                if let Some(r) = self.region(e.x, e.y) {
                    self.velocity.remove(&r.id);
                    // A wheel event may represent many notches queued during a
                    // slow frame. The region already bounds the final position.
                    if e.delta.is_finite() {
                        self.scroll(&r, e.delta);
                    }
                }
            }
            "scroll" => {
                if let Some(r) = self.scene.scrolls.iter().find(|s| s.id == e.id).cloned() {
                    self.velocity.remove(&r.id);
                    self.set_scroll(&r, e.delta);
                }
            }
            "tick" => self.tick(&e),
            "key" => self.navigate(&e),
            "cancel" => {
                if self.captures.remove(&e.pointer).is_some() {
                    self.dirty = true;
                }
                self.pointer = None;
                if let Some((_, v)) = self.drawer {
                    self.drawer_target = Some(v.round())
                }
            }
            "leave" => self.pointer = None,
            "blur" => self.suspend(),
            _ => (),
        }
        self.last_time = e.time;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rhfiles_ui_kit::rect;

    #[test]
    fn layout_hover_uses_localized_title_and_clears_on_leave_or_press() {
        let mut host = Engine::default();
        host.screen = rect(0., 0., 320., 240.);
        for (i, mode) in ["details", "thumbnails", "cards", "columns"]
            .iter()
            .enumerate()
        {
            let id = format!("layout:{mode}");
            let x = 208. + i as f32 * 28.;
            host.hits.push(Hit {
                id: id.clone(),
                rect: rect(x, 0., 27., 27.),
            });
            host.model.tools.push(rhfiles_ui_kit::Command {
                id,
                title: format!("translated {mode}"),
                ..Default::default()
            });
            let time = 1000. * i as f64;
            let input = |kind: &str, dt: f64| Input {
                kind: kind.into(),
                x: x + 10.,
                y: 10.,
                time: time + dt,
                ..Default::default()
            };
            host.process(input("move", 0.));
            assert!(!host.layout_tip().unwrap().2);
            host.process(input("tick", 450.));
            let (_, title, ready) = host.layout_tip().unwrap();
            assert!(ready);
            assert_eq!(title, format!("translated {mode}"));
            assert!(!host.desktop_feedback().draw.is_empty());
            host.process(input("leave", 460.));
            assert!(host.layout_tip().is_none());
            host.process(input("move", 480.));
            host.process(input("down", 490.));
            assert!(host.layout_tip().is_none());
            host.suspend();
        }
    }
    fn tab_host() -> Engine {
        let mut host = Engine::default();
        host.screen = rect(0., 0., 720., 500.);
        host.model.panes.resize_with(2, Default::default);
        for i in 0..3 {
            let x = 10. + 120. * i as f32;
            let id = format!("tab:1:{i}");
            let aux = if i == 0 {
                String::new()
            } else {
                format!("tabclose:1:{i}")
            };
            host.hits.push(Hit {
                id: id.clone(),
                rect: rect(x, 0., 116., 30.),
            });
            if !aux.is_empty() {
                host.hits.push(Hit {
                    id: aux.clone(),
                    rect: rect(x + 95., 3., 20., 24.),
                });
            }
            host.model.panes[1].tabs.push(rhfiles_ui_kit::Command {
                id,
                aux,
                title: format!("目录{i}"),
                ..Default::default()
            });
        }
        host
    }
    fn mouse(kind: &str, x: f32, y: f32) -> Input {
        Input {
            kind: kind.into(),
            x,
            y,
            ..Default::default()
        }
    }
    #[test]
    fn file_drag_uses_all_selected_rows_and_only_adds_plus_for_copy() {
        use rhfiles_ui_kit::{Paint, Row};
        for (index, ctrl, expected, icons) in [
            (
                2,
                false,
                vec!["A", "B", "doc.pdf"],
                vec!["folder", "folder", "pdf"],
            ),
            (
                2,
                true,
                vec!["A", "B", "doc.pdf", "+"],
                vec!["folder", "folder", "pdf"],
            ),
            (4, false, vec!["single.txt"], vec!["txt"]),
        ] {
            let mut host = tab_host();
            let pane = &mut host.model.panes[1];
            pane.viewport = Some(rect(100., 60., 200., 300.));
            pane.count = 501;
            pane.selected = 3;
            pane.drag_items = vec![
                ("folder".into(), "A".into(), "".into()),
                ("folder".into(), "B".into(), "".into()),
                ("pdf".into(), "doc.pdf".into(), "".into()),
            ];
            host.selection[1].indices = [2, 3, 500].into_iter().collect();
            host.hits.push(Hit {
                id: format!("file:1:{index}"),
                rect: rect(100., 60., 200., 32.),
            });
            host.pages[1] = Some(crate::engine::Page {
                pane: 1,
                items: vec![Row {
                    index,
                    name: if index == 4 { "single.txt" } else { "folder" }.into(),
                    folder: index == 2,
                    icon: "txt".into(),
                    ..Default::default()
                }],
                ..Default::default()
            });
            host.process(mouse("down", 130., 72.));
            let mut event = mouse("move", 170., 140.);
            event.ctrl = ctrl;
            host.process(event);
            let scene = host.desktop_feedback();
            assert_eq!(
                scene
                    .draw
                    .iter()
                    .filter_map(|p| match p {
                        Paint::Icon(_, icon, _) => Some(icon.as_str()),
                        _ => None,
                    })
                    .collect::<Vec<_>>(),
                icons
            );
            let labels: Vec<_> = scene
                .draw
                .iter()
                .filter_map(|p| match p {
                    Paint::Text(_, _, _, text, _, _) => Some(text.as_str()),
                    _ => None,
                })
                .collect();
            assert_eq!(labels, expected);
        }
    }
    #[test]
    fn named_previews_stay_in_bounds_and_release_space_without_moving_the_list() {
        use rhfiles_ui_kit::Paint;
        for count in [2, 5, 6, 10, 11, 143, 512] {
            let mut host = tab_host();
            let pane = &mut host.model.panes[0];
            pane.count = count;
            pane.selected = count;
            let entries = |start: usize, len: usize| {
                (start..start + len)
                    .map(|i| ("folder".to_string(), format!("Folder-{i}"), String::new()))
                    .collect::<Vec<_>>()
            };
            pane.drag_items = entries(0, count.min(10));
            host.selection[0].indices = (0..count).collect();
            host.hits.push(Hit {
                id: "file:0:0".into(),
                rect: rect(60., 80., 260., 30.),
            });
            host.process(mouse("down", 90., 95.));
            for (x, y) in [(0., 0.), (719., 0.), (719., 499.), (0., 499.)] {
                host.process(mouse("move", x, y));
                let scene = host.desktop_feedback();
                let cells: Vec<_> = scene
                    .draw
                    .iter()
                    .filter_map(|op| match op {
                        Paint::Icon(b, _, _) => Some(b),
                        _ => None,
                    })
                    .collect();
                assert_eq!(cells.len(), if count > 10 { 5 } else { count });
                assert_eq!(cells[0].y == cells[1].y, (6..=10).contains(&count));
                for op in &scene.draw {
                    if let Paint::Box(b, _, fill, _) = op {
                        if fill == "card" {
                            assert!(
                                b.x >= 0.
                                    && b.y >= 0.
                                    && b.right() <= 720.
                                    && b.bottom() <= 500.
                                    && !b.has(x, y)
                            );
                        }
                    }
                }
            }
            let start = count.saturating_sub(20);
            let mut key = mouse("dragList", 0., 0.);
            key.list = Some(DragList {
                start,
                total: count,
                items: entries(start, count - start),
            });
            host.process(key);
            assert!(host.desktop_feedback().draw.iter().any(
                |op| matches!(op,Paint::Text(_,_,_,s,_,_) if s==&format!("Folder-{}",count-1))
            ));
            host.process(mouse("dragList", 0., 0.));
            assert!(host.captures[&0].expanded.is_none());
            assert_eq!(host.selection[0].indices.len(), count);
            host.process(mouse("cancel", 0., 499.));
            assert!(host.desktop_feedback().draw.is_empty() && host.actions.is_empty());
        }
    }
    #[test]
    fn tab_drag_follows_mouse_without_rebuilding_layout_then_drops_over_close() {
        use rhfiles_ui_kit::Paint;
        let mut host = tab_host();
        host.process(mouse("down", 140., 15.));
        host.process(mouse("move", 143., 15.));
        assert!(host.desktop_feedback().draw.is_empty());
        for i in 0..1000 {
            let x = 260. + (i % 100) as f32;
            host.process(mouse("move", x, 15.));
            let scene = host.desktop_feedback();
            assert!(scene
                .draw
                .iter()
                .any(|p| matches!(p,Paint::Box(b,_,fill,edge)
                if fill=="card" && edge=="accent" && b.x==x-10. && b.y>30.)));
            assert!(scene.draw.iter().any(|p| matches!(p,Paint::Box(b,_,fill,_)
                if b.w == 3. && b.x == 367. && fill=="accent")));
            assert!(!host.dirty && host.actions.is_empty());
        }
        host.process(mouse("up", 350., 15.));
        assert!(host.desktop_feedback().draw.is_empty());
        assert_eq!(host.actions.len(), 1);
        let a = &host.actions[0];
        assert_eq!(
            (a.kind.as_str(), a.pane, a.target.as_str()),
            ("drop", 1, "tab:1:2")
        );
    }
    #[test]
    fn tab_drag_detaches_only_on_release_outside_even_if_moves_were_coalesced() {
        for (x, y) in [(-20., 15.), (721., 15.), (235., -1.), (0., 501.)] {
            let mut host = tab_host();
            host.process(mouse("down", 140., 15.));
            host.process(mouse("up", x, y));
            host.process(mouse("up", x, y));
            assert_eq!(host.actions.len(), 1);
            let a = &host.actions[0];
            assert_eq!(
                (a.kind.as_str(), a.id.as_str(), a.x, a.y),
                ("detach", "tab:1:1", x, y)
            );
        }
    }
    #[test]
    fn tab_drag_cancel_return_inside_and_pinned_boundary_never_move_tabs() {
        for end in ["cancel", "blur", "Escape", "blank", "pinned"] {
            let mut host = tab_host();
            host.process(mouse("down", 140., 15.));
            host.process(mouse("move", -80., 15.));
            assert!(!host.desktop_feedback().draw.is_empty());
            match end {
                "blank" => host.process(mouse("up", 200., 140.)),
                "pinned" => host.process(mouse("up", 30., 15.)),
                "Escape" => host.process(Input {
                    kind: "key".into(),
                    key: "Escape".into(),
                    ..Default::default()
                }),
                _ => host.process(mouse(end, 0., 0.)),
            }
            host.process(mouse("up", -90., 15.));
            assert!(
                host.actions.is_empty() && host.desktop_feedback().draw.is_empty(),
                "{end}"
            );
        }
    }

    fn list() -> Engine {
        let mut engine = Engine::default();
        engine.model.phone = true;
        engine.model.panes.push(Default::default());
        engine.scene.scrolls.push(Scroll {
            id: "files:0".into(),
            rect: rect(0., 0., 350., 400.),
            max: 10000.,
            ..Default::default()
        });
        engine
    }
    fn touch(kind: &str, y: f32, time: f64) -> Input {
        Input {
            kind: kind.into(),
            x: 100.,
            y,
            time,
            touch: true,
            ..Default::default()
        }
    }
    #[test]
    fn drawer_thumb_tracks_the_finger_and_releases_on_cancel_or_up() {
        for end in ["cancel", "up"] {
            let mut engine = list();
            let region = &mut engine.scene.scrolls[0];
            region.id = "drawer:0".into();
            region.thumb = Some(rect(341., 0., 9., 96.));
            engine.drawer = Some((0, 1.));
            let mut event = touch("down", 25., 0.);
            event.x = 320.; // Outside the visible line, within the original finger target.
            engine.process(event);
            assert!(engine.held_thumb_at(349., 25.));
            engine.process(touch("move", 329., 60.));
            assert_eq!(engine.offsets["drawer:0"], 10000.);
            engine.scene.scrolls[0].thumb = Some(rect(341., 304., 9., 96.));
            assert!(!engine.held_thumb_at(349., 25.));
            assert!(engine.held_thumb_at(349., 329.));
            engine.process(touch(end, 329., 70.));
            assert!(!engine.held_thumb_at(349., 329.));
            assert!(engine.actions.is_empty());
        }
    }
    #[test]
    fn mouse_press_can_move_inside_one_toolbar_button() {
        for (moves, release, touch, clicks) in [
            (vec![12.], 14., false, 1),
            (vec![], 14., false, 1),
            (vec![12.], 35., false, 0),
            (vec![35.], 14., false, 0),
            (vec![17.], 17., true, 0),
        ] {
            let mut engine = Engine::default();
            engine.model.panes.push(Default::default());
            for (x, id) in [(0., "toolbar:settings"), (30., "toolbar:preview")] {
                engine.hits.push(Hit {
                    id: id.into(),
                    rect: rect(x, 0., 30., 30.),
                });
            }
            let pointer = |kind: &str, x| Input {
                kind: kind.into(),
                x,
                y: 15.,
                touch,
                ..Default::default()
            };
            engine.process(pointer("down", 4.));
            for x in moves {
                engine.process(pointer("move", x));
            }
            engine.process(pointer("up", release));
            assert_eq!(engine.actions.len(), clicks);
            if clicks == 1 {
                assert_eq!(engine.actions[0].id, "toolbar:settings");
                assert_eq!(engine.actions[0].kind, "click");
            }
        }
    }
    #[test]
    fn coalesced_swipe_matches_travel_including_touch_up() {
        for movement in [
            vec![],
            vec![(348., 12.), (343., 19.), (220., 145.), (100., 265.)],
        ] {
            let mut engine = list();
            engine.process(touch("down", 350., 6.));
            for (y, time) in movement {
                engine.process(touch("move", y, time));
            }
            engine.process(touch("up", 50., 310.));
            assert!((engine.offsets["files:0"] - 300.).abs() < 0.01);
            assert!(engine.actions.is_empty());
            engine.process(touch("tick", 0., 326.));
            assert!(engine.offsets["files:0"] > 300.);
            engine.process(touch("down", 120., 331.));
            assert!(engine.velocity.is_empty());
        }
    }
    #[test]
    fn stationary_release_stops_and_wheel_keeps_merged_notches() {
        let mut engine = list();
        engine.process(touch("down", 350., 1.));
        engine.process(touch("move", 90., 200.));
        engine.process(touch("up", 90., 380.));
        assert!(engine.velocity.is_empty());
        engine.process(Input {
            delta: 1200.,
            ..touch("wheel", 100., 395.)
        });
        assert_eq!(engine.offsets["files:0"], 1460.);
    }
}
