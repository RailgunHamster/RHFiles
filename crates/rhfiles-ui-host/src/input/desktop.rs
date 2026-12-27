//! Desktop details use the actual rendered header as the drag boundary.
//! The selection sent to the application changes only when the marquee ends.
use super::{Action, Capture, Engine, Input, Mode};
use rhfiles_ui_kit::{rect, selection::Selection, Bounds, Scene};

impl Capture {
    pub(super) fn dragging_files(&self) -> bool {
        self.mode == Mode::Drag && !self.start.touch && self.hit.starts_with("file:")
    }
    pub(super) fn row(&self) -> Option<usize> {
        self.hit
            .strip_prefix("file:")?
            .split_once(':')?
            .1
            .parse()
            .ok()
    }
}
impl Engine {
    pub(super) fn is_marquee_start(&self, c: &Capture) -> bool {
        if self.model.phone || c.start.touch || c.start.button != 0 {
            return false;
        }
        if c.hit.starts_with("blank:") {
            return true;
        }
        if c.row().is_none() || self.model.panes[c.pane].layout != "details" {
            return false;
        }
        let name = format!("sort:{}:name", c.pane);
        self.hits
            .iter()
            .find(|h| h.id == name)
            .is_some_and(|h| c.start.x >= h.rect.right())
    }

    // Keep the anchor in content coordinates as the viewport scrolls.
    fn band(&self, c: &Capture, e: &Input) -> Option<(Bounds, Bounds, f32)> {
        let start = c.region.as_ref()?;
        let view = self.scene.scrolls.iter().find(|s| s.id == start.id)?;
        let offset = self.offsets.get(&view.id).copied().unwrap_or(view.offset);
        let y = c.start.y + start.offset - offset;
        let end = e.y.clamp(view.rect.y, view.rect.bottom());
        let b = rect(
            c.start.x.min(e.x),
            y.min(end),
            (e.x - c.start.x).abs().max(1.),
            (end - y).abs().max(1.),
        );
        Some((b, view.rect, offset))
    }
    fn marquee_set(&self, c: &Capture, e: &Input) -> Selection {
        let mut selected = if c.start.ctrl || c.start.shift {
            self.selection[c.pane].clone()
        } else {
            Selection::default()
        };
        let Some((area, view, offset)) = self.band(c, e) else {
            return selected;
        };
        let pane = &self.model.panes[c.pane];
        let mut add = |idx| {
            selected.indices.insert(idx);
            selected.anchor.get_or_insert(idx);
            selected.focus = Some(idx);
        };
        if pane.layout == "details" {
            // Group headers consume one stride, never a file index. Include
            // offscreen rows without asking the backend for their metadata.
            let stride = c.region.as_ref().unwrap().stride.max(1.);
            let first = ((area.y - view.y + offset) / stride).floor() as usize;
            let end = ((area.bottom() - view.y + offset) / stride).ceil() as usize;
            let mut group = pane
                .groups
                .iter()
                .enumerate()
                .take_while(|(i, g)| *i + g.start < first)
                .count();
            for visual in first..end.min(pane.count + pane.groups.len()) {
                let idx = visual - group;
                if pane.groups.get(group).is_some_and(|g| g.start == idx) {
                    group += 1;
                    continue;
                }
                add(idx);
            }
        } else {
            let prefix = format!("file:{}:", c.pane);
            for h in &self.hits {
                if let Some(idx) =
                    h.id.strip_prefix(&prefix)
                        .and_then(|v| v.parse::<usize>().ok())
                {
                    let b = area.intersect(h.rect);
                    if b.w > 0. && b.h > 0. {
                        add(idx);
                    }
                }
            }
        }
        selected
    }
    pub(super) fn commit_band(&mut self, c: &Capture, e: &Input) {
        let selected = self.marquee_set(c, e);
        self.actions.push(Action {
            id: format!("selection:{}", c.pane),
            kind: "marquee".into(),
            pane: c.pane,
            epoch: self.model.panes[c.pane].epoch.clone(),
            indices: Some(selected.indices.iter().copied().collect()),
            focus: selected.focus,
            anchor: selected.anchor,
            ..Default::default()
        });
        self.selection[c.pane] = selected;
        self.dirty = true;
    }
    pub(crate) fn live_selection(&self, pane: usize) -> Option<Selection> {
        if self.model.phone {
            return None;
        }
        let c = self.captures.values().find(|c| c.pane == pane)?;
        if c.mode == Mode::Marquee {
            return Some(self.marquee_set(c, &c.last));
        }
        if c.dragging_files() {
            let index = c.row()?;
            if !self.selection[pane].indices.contains(&index) {
                let mut set = Selection::default();
                set.click(index, self.model.panes[pane].count, false, false);
                return Some(set);
            }
        }
        None
    }

    fn accepts_drag(&self, c: &Capture, id: &str) -> bool {
        if id == c.hit {
            return false;
        }
        let mut fields = id.split(':');
        let role = fields.next();
        let Some(pane) = fields.next().and_then(|v| v.parse::<usize>().ok()) else {
            return false;
        };
        if role == Some("tab") {
            return !self.model.panes.get(pane).is_some_and(|p| {
                pane == c.pane && p.tabs.iter().any(|tab| tab.selected && tab.id == id)
            });
        }
        let Some(p) = self.model.panes.get(pane) else {
            return false;
        };
        if p.layout == "recycle" {
            return false;
        }
        if role == Some("blank") {
            return pane != c.pane;
        }
        if role != Some("file") {
            return false;
        }
        let Some(idx) = fields.next().and_then(|v| v.parse().ok()) else {
            return false;
        };
        let sel = &self.selection[c.pane].indices;
        if pane == c.pane && c.row().is_some_and(|i| sel.contains(&i)) && sel.contains(&idx) {
            return false;
        }
        pane != c.pane
            || self.pages[pane]
                .as_ref()
                .is_some_and(|page| page.items.iter().any(|row| row.index == idx && row.folder))
    }

    pub(crate) fn desktop_feedback(&self) -> Scene {
        let mut s = Scene::new();
        if self.model.phone {
            return s;
        }
        for c in self.captures.values() {
            let e = &c.last;
            if c.mode == Mode::Marquee {
                if let Some((b, view, _)) = self.band(c, e) {
                    s.clip(view);
                    s.round(b.intersect(view), 2., "marqueeFill", "accent");
                    s.end_clip();
                }
            } else if c.dragging_files() {
                let Some((title, icon)) = &c.drag_label else {
                    continue;
                };
                let sel = &self.selection[c.pane];
                let n = if c.row().is_some_and(|i| sel.indices.contains(&i)) {
                    sel.indices.len()
                } else {
                    1
                };
                if let Some(h) = self.hit(e.x, e.y) {
                    if self.accepts_drag(c, &h.id) {
                        s.round(h.rect.pad(1.), 5., "", "accent");
                    }
                }
                let w = 240f32.min(self.screen.w);
                let x = (e.x + 16.).min(self.screen.right() - w).max(0.);
                let y = if e.y + 60. > self.screen.bottom() {
                    (e.y - 54.).max(0.)
                } else {
                    e.y + 16.
                };
                let b = rect(x, y, w, 39.);
                s.round(b.inner(0., 3., w, 39.), 9., "dragShadow", "");
                s.round(b, 9., "card", "accent");
                s.icon(b.inner(10., 9., 21., 21.), icon, "file");
                s.left(b.inner(39., 0., w - 89., 39.), title, 13., "text");
                s.round(b.inner(w - 44., 8., 35., 23.), 11., "accent", "");
                let count = if e.ctrl {
                    format!("+{n}")
                } else {
                    n.to_string()
                };
                s.center(b.inner(w - 44., 8., 35., 23.), &count, 12., "white");
            }
        }
        s
    }
}
