//! Pointer capture is per finger, never global. A view revision can invalidate a
//! capture but can never retarget the pointer-up to a new filename.
mod desktop;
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
}
impl Capture {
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
                        && (c.hit.starts_with("file:") || c.hit.starts_with("blank:"))
                    {
                        self.moved(&mut c, &e);
                    }
                    if c.dragging_files() {
                        self.dirty = true;
                    }
                    self.finish(c, &e, over.as_ref().map_or("", |v| v.id.as_str()));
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
