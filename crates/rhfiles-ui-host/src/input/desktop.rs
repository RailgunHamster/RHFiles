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

    // The insertion marker and mouse-up use exactly the same visible targets.
    // The close button is part of its parent tab for drops, never for presses.
    pub(super) fn tab_destination(&self, c: &Capture, e: &Input) -> Option<(&str, Bounds, bool)> {
        let tabs = &self.model.panes.get(c.pane)?.tabs;
        let from = tabs.iter().position(|t| t.id == c.hit)?;
        let hit = self.hit(e.x, e.y)?;
        let to = tabs
            .iter()
            .position(|t| t.id == hit.id || (!t.aux.is_empty() && t.aux == hit.id))?;
        if from == to || tabs[from].aux.is_empty() != tabs[to].aux.is_empty() {
            return None;
        }
        let target = self.hits.iter().find(|h| h.id == tabs[to].id)?;
        Some((&target.id, target.rect, from < to))
    }

    fn tab_feedback(&self, s: &mut Scene, c: &Capture, e: &Input) {
        let Some(tab) = self
            .model
            .panes
            .get(c.pane)
            .and_then(|p| p.tabs.iter().find(|t| t.id == c.hit))
        else {
            return;
        };
        let Some(origin) = self.hits.iter().find(|h| h.id == c.hit).map(|h| h.rect) else {
            return;
        };
        let outside = !self.screen.has(e.x, e.y);
        let w = origin.w.min(320.).min(self.screen.w);
        let h = origin.h.min(self.screen.h);
        let x = (e.x - (c.start.x - origin.x).clamp(0., w)).clamp(0., (self.screen.w - w).max(0.));
        // Keep the preview below the pointer, leaving the target and insertion
        // line visible. Paint the line first so it can never cut through text.
        let y = (e.y + h * 0.5 + 3.).clamp(0., (self.screen.h - h).max(0.));
        let card = rect(x, y, w, h);
        s.round(origin, 8., "marqueeFill", "accent");
        if let Some((_, b, after)) = self.tab_destination(c, e) {
            let x = if after { b.right() + 1. } else { b.x - 4. };
            s.round(rect(x, b.y, 3., b.h), 1.5, "accent", "");
        }
        s.round(card.inner(1., 3., w, h), 8., "soft", "border");
        s.round(card, 8., "card", "accent");
        // Draw the grip and the tear-off indicator even on machines without symbol fonts.
        if outside {
            s.round(card.inner(6., h / 2. - 4., 11., 9.), 2., "card", "accent");
            s.round(card.inner(10., h / 2. - 7., 11., 9.), 2., "card", "accent");
        } else {
            for dx in [10., 15.] {
                for dy in [-6., -1., 4.] {
                    s.round(card.inner(dx, h / 2. + dy, 2.5, 2.5), 1.25, "accent", "");
                }
            }
        }
        s.text(
            card.inner(26., 0., (w - 34.).max(0.), h),
            &tab.title,
            12.,
            "text",
            rhfiles_ui_kit::TAB_PATH,
            false,
        );
    }

    fn drag_count(&self, c: &Capture) -> usize {
        let indices = &self.selection[c.pane].indices;
        if c.row().is_some_and(|i| indices.contains(&i)) {
            indices.len()
        } else {
            1
        }
    }

    pub(crate) fn file_drag(&self) -> Option<(i64, usize, usize, usize)> {
        self.captures
            .values()
            .find(|c| !self.model.phone && c.dragging_files())
            .and_then(|c| Some((c.start.pointer, c.pane, self.drag_count(c), c.row()?)))
    }

    pub(crate) fn layout_tip(&self) -> Option<(Bounds, &str, bool)> {
        let (id, start) = self.layout_hover.as_ref()?;
        let [x, y] = self.pointer?;
        let hit = self.hit(x, y).filter(|h| h.id == *id)?;
        let tool = self
            .model
            .tools
            .iter()
            .find(|t| t.id == *id && !t.title.is_empty())?;
        Some((hit.rect, &tool.title, self.last_time - start >= 420.))
    }

    pub(crate) fn desktop_feedback(&self) -> Scene {
        let mut s = Scene::new();

        if self.model.phone {
            return s;
        }
        if let Some((button, title, true)) = self.layout_tip() {
            let screen = self.screen;
            let width = (rhfiles_ui_kit::advance(title, 12.) + 24.).min((screen.w - 8.).max(1.));
            let x = (button.x + (button.w - width) / 2.)
                .min(screen.right() - width - 4.)
                .max(screen.x + 4.);
            let y = if button.bottom() + 38. <= screen.bottom() {
                button.bottom() + 6.
            } else {
                (button.y - 34.).max(screen.y)
            };
            let tip = rect(x, y, width, 28.);
            s.round(tip, 6., "card", "border");
            s.center(tip, title, 12., "text");
        }
        for c in self.captures.values() {
            let e = &c.last;
            if c.mode == Mode::Marquee {
                if let Some((b, view, _)) = self.band(c, e) {
                    s.clip(view);
                    s.round(b.intersect(view), 2., "marqueeFill", "accent");
                    s.end_clip();
                }
            } else if c.dragging_tab() {
                self.tab_feedback(&mut s, c, e);
            } else if c.dragging_files() {
                self.file_feedback(&mut s, c);
            }
        }
        s
    }

    fn drop_name(&self, c: &Capture, s: &mut Scene) -> Option<&str> {
        let hit = self.hit(c.last.x, c.last.y)?;
        if !self.accepts_drag(c, &hit.id) {
            return None;
        }
        let mut id = hit.id.split(':');
        let role = id.next()?;
        let pane: usize = id.next()?.parse().ok()?;
        let p = self.model.panes.get(pane)?;
        let name = match role {
            "tab" => {
                let t = p.tabs.iter().find(|t| t.id == hit.id)?;
                if t.title == "home://" || (pane == c.pane && t.title == p.title) {
                    return None;
                }
                t.title.as_str()
            }
            "file" => {
                let index: usize = id.next()?.parse().ok()?;
                let row = self.pages[pane]
                    .as_ref()?
                    .items
                    .iter()
                    .find(|r| r.index == index)?;
                if row.folder {
                    row.name.as_str()
                } else {
                    p.title.as_str()
                }
            }
            _ => p.title.as_str(),
        };
        if name.is_empty() {
            return None;
        }
        s.round(hit.rect.pad(1.), 5., "", "accent");
        Some(name)
    }

    fn file_feedback(&self, s: &mut Scene, c: &Capture) {
        let e = &c.last;
        let total = self.drag_count(c);
        let pane = &self.model.panes[c.pane];
        let expanded = c.expanded.as_ref();
        let zh = self.model.language.starts_with("zh");
        let target = self.drop_name(c, s);
        let compact = total > 10 && expanded.is_none();
        let single;
        let data = if total == 1 {
            let Some((title, icon)) = &c.drag_label else {
                return;
            };
            single = [(icon.clone(), title.clone(), String::new())];
            &single[..]
        } else if let Some(list) = expanded {
            &list.items[..]
        } else {
            let max = if compact { 5 } else { 10 };
            &pane.drag_items[..pane.drag_items.len().min(max)]
        };
        if data.is_empty() {
            return;
        }
        let cols = if !compact && total > 5 && (expanded.is_none() || self.screen.w >= 460.) {
            2
        } else {
            1
        };
        let rows = data.len().div_ceil(cols);
        let page = expanded.filter(|list| list.total > list.items.len() && total > 1);
        let footer = compact || page.is_some();
        let width: f32 = match (expanded.is_some(), cols) {
            (true, 2) => 672.,
            (true, _) => 464.,
            (_, 2) => 408.,
            _ if compact || target.is_some() => 292.,
            _ => 248.,
        };
        let extra = if e.ctrl { 30. } else { 0. };
        let w = (width + extra).min(self.screen.w);
        let fixed = 12. + (footer as u8 + target.is_some() as u8) as f32 * 28.;
        let step = (if total == 1 { 28f32 } else { 29f32 })
            .min(((self.screen.h - fixed) / rows as f32).max(1.));
        let h = fixed + step * rows as f32;
        let b = drag_card(s, self.screen, e, w, h);
        let cell = (w - 16. - extra) / cols as f32;
        for (i, (icon, name, parent)) in data.iter().enumerate() {
            let row = b.inner(
                8. + (i % cols) as f32 * cell,
                6. + (i / cols) as f32 * step,
                cell,
                step,
            );
            let size = (step - 3.).clamp(1., 21.);
            s.icon(row.inner(2., (step - size) * 0.5, size, size), icon, "file");
            let label = if parent.is_empty() {
                name.clone()
            } else {
                format!("{name} · {parent}")
            };
            s.text(
                row.inner(29., 0., cell - 34., step),
                &label,
                13.,
                "text",
                super::DRAG_NAME,
                false,
            );
        }
        if e.ctrl {
            copy_badge(s, b);
        }
        let mut y = 6. + rows as f32 * step;
        if footer {
            let hint = if let Some(list) = page {
                let from = list.start + 1;
                let to = list.start + list.items.len();
                if zh {
                    format!("{from}–{to} / {total} 项   ·   滚轮或翻页键查看更多")
                } else {
                    format!("{from}–{to} of {total}   ·   Scroll or use PgUp / PgDn")
                }
            } else {
                let rest = total - data.len();
                if zh {
                    format!("另有 {rest} 项   ·   按住空格展开")
                } else {
                    format!("{rest} more   ·   Hold Space for the list")
                }
            };
            s.fill(b.inner(10., y, w - 20., 1.), "border");
            s.left(b.inner(12., y + 2., w - 24., 26.), &hint, 12., "muted");
            y += 28.;
        }
        if let Some(dest) = target {
            let verb = match (zh, e.ctrl) {
                (true, true) => "复制到",
                (true, false) => "移动到",
                (false, true) => "Copy to",
                (false, false) => "Move to",
            };
            s.fill(b.inner(10., y, w - 20., 1.), "border");
            s.text(
                b.inner(12., y + 2., w - 24., 26.),
                &format!("{verb}  {dest}"),
                12.,
                "accent",
                super::DRAG_NAME,
                true,
            );
        }
    }
}

fn drag_card(s: &mut Scene, screen: Bounds, e: &Input, w: f32, h: f32) -> Bounds {
    let axis = |p: f32, extent: f32, limit: f32| {
        let start = if p + extent + 16. <= limit {
            p + 16.
        } else {
            p - extent - 16.
        };
        start.clamp(0., (limit - extent).max(0.))
    };
    let b = rect(axis(e.x, w, screen.w), axis(e.y, h, screen.h), w, h);
    s.round(b.inner(0., 3., w, h), 9., "dragShadow", "");
    s.round(b, 9., "card", "accent");
    b
}

fn copy_badge(s: &mut Scene, b: Bounds) {
    let badge = b.inner(b.w - 32., (b.h - 23.) * 0.5, 23., 23.);
    s.round(badge, 11., "accent", "");
    s.center(badge, "+", 15., "white");
}
