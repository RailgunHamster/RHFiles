//! Desktop workspace provider. The same ABI is used in the bundled and live generations.
use rhfiles_ui_kit::*;
plugin!("ui-desktop", layout);

fn tabs(s: &mut Scene, b: Bounds, p: &Pane, i: usize) {
    s.fill(b, "background");
    s.clip(b);
    let mut x = b.x + 10.;
    let available = (b.w - 60.).max(80.);
    let widths: Vec<_> = p
        .tabs
        .iter()
        .map(|tab| (advance(&tab.title, 12.5) + 52.).clamp(96., 310.))
        .collect();
    let total: f32 = widths.iter().map(|x| x + 4.).sum();
    let factor = (available / total).min(1.);
    let mut start = 0;
    let mut caret = 0.;
    let selected = p.tabs.iter().position(|t| t.selected).unwrap_or_default();
    for w in widths.iter().take(selected + 1) {
        caret += (w * factor).max(86.) + 4.;
    }
    while start < selected && caret > available {
        caret -= (widths[start] * factor).max(86.) + 4.;
        start += 1;
    }
    let mut shown = 0;
    for (j, tab) in p.tabs.iter().enumerate().skip(start) {
        let w = (widths[j] * factor).max(86.).min(available);
        if x + w > b.right() - 34. && shown > 0 {
            break;
        }
        let a = rect(x, b.y + 7., w, b.h);
        s.round(a, 9., if tab.selected { "card" } else { "soft" }, "border");
        if tab.selected {
            s.round(a.inner(2., 1., w - 4., 3.), 2., "accent", "")
        }
        s.hit(a, &tab.id, 8.);
        let c = if tab.selected { "text" } else { "muted" };
        let mut left = 13.;
        if !tab.icon.is_empty() {
            s.icon(
                a.inner(left, 0., 13., b.h - 7.).square(13.),
                &tab.icon,
                "accent",
            );
            left += 17.;
        }
        s.text(
            a.inner(left, 1., w - left - 28., b.h - 7.),
            &tab.title,
            12.5,
            c,
            -1,
            tab.selected,
        );
        if !tab.aux.is_empty() {
            let close = a.inner(w - 26., 8., 19., 19.);
            s.hit(close, &tab.aux, 4.);
            s.icon(close.square(11.), "close", "dim");
        }
        x += w + 4.;
        shown += 1;
    }
    if shown < p.tabs.len() {
        let more = rect(b.right() - 31., b.y + 10., 27., 28.);
        s.hit(more, format!("tablist:{i}"), 5.);
        s.icon(more.square(16.), "more", "sub");
        x = x.min(more.x - 28.)
    }
    let new_tab = rect(x, b.y + 10., 27., 28.);
    s.hit(new_tab, format!("newtab:{i}"), 6.);
    s.icon(new_tab.square(15.), "plus", "muted");
    s.end_clip();
}

fn nav(s: &mut Scene, b: Bounds, p: &Pane, i: usize, m: &Model, search: bool) {
    s.fill(b, "card");
    let nav_width = if b.w >= 490. { 128. } else { 96. };
    let nav = b.inner(10., 6., nav_width, 34.);
    s.round(nav, 9., "soft", "divider");
    let bw = (nav.w - 6.) / 4.;
    for (j, k) in ["back", "forward", "up", "home"].iter().enumerate() {
        let a = nav.inner(3. + j as f32 * bw, 2., bw, 30.);
        s.hit(a, format!("nav:{i}:{k}"), 5.);
        s.icon(a.square(14.), k, "sub");
    }
    let sw = if search {
        (b.w * 0.265).clamp(160., 360.)
    } else {
        0.
    };
    let address = rect(
        nav.right() + 8.,
        nav.y,
        b.right() - nav.right() - 18. - sw - if search { 8. } else { 0. },
        34.,
    );
    s.round(address, 8., "input", "border");
    s.hit(address, format!("address:{i}"), -1.);
    let inner = address.inner(8., 2., address.w - 40., 30.);
    s.clip(inner);
    let mut x = inner.x;
    if p.crumbs.is_empty() {
        s.left(inner, &p.path, 12.5, "text");
    }
    let mut widths = Vec::new();
    let mut total = 0.;
    for c in p.crumbs.iter().rev() {
        let w = (advance(&c.title, 12.5) + 16.).min(inner.w);
        if total + w > inner.w {
            break;
        }
        widths.push(w);
        total += w + 12.;
    }
    for (c, w) in p
        .crumbs
        .iter()
        .skip(p.crumbs.len() - widths.len())
        .zip(widths.iter().rev())
    {
        if x > inner.x {
            s.icon(rect(x, inner.cy() - 5., 10., 10.), "forward", "dim");
            x += 12.;
        }
        let r = rect(x, inner.y + 2., *w, 26.);
        s.hit(r, &c.id, 5.);
        s.center(r, &c.title, 12.5, "text");
        x += w;
    }
    s.end_clip();
    let fav = address.inner(address.w - 32., 3., 28., 28.);
    s.hit(fav, format!("favorite:{i}"), 6.);
    s.icon(
        fav.square(15.),
        if m.favorite { "starFill" } else { "star" },
        if m.favorite { "gold" } else { "muted" },
    );
    if search {
        let a = rect(address.right() + 8., nav.y, sw, 34.);
        s.round(a, 8., "input", "border");
        s.hit(a, "search", -1.);
        s.icon(a.inner(8., 0., 14., 34.).square(14.), "search", "dim");
        s.left(
            a.inner(29., 0., a.w - 114., 34.),
            if m.search.is_empty() {
                &m.search_hint
            } else {
                &m.search
            },
            12.,
            if m.search.is_empty() { "dim" } else { "text" },
        );
        for (j, k) in ["scope", "mode", "help"].iter().enumerate() {
            let bt = a.inner(a.w - 82. + j as f32 * 26., 4., 25., 26.);
            s.hit(bt, format!("search:{k}"), 5.);
            if *k == "mode" {
                s.center(bt, "Ab", 11., "sub")
            } else {
                s.icon(
                    bt.square(13.),
                    if *k == "scope" { "folderLine" } else { "help" },
                    "muted",
                )
            }
        }
    }
    s.fill(b.inner(0., b.h - 1., b.w, 1.), "divider");
}

fn toolbar(s: &mut Scene, b: Bounds, m: &Model) {
    s.fill(b, "card");
    let mut end = b.right() - 9.;
    for t in m.tools.iter().rev() {
        end -= 31.;
        let r = rect(end, b.y + 5., 30., 31.);
        if t.id.starts_with("layout:") {
            s.round(r, 6., "soft", "")
        }
        s.button(r, t, false);
    }
    let captions = m
        .toolbar
        .iter()
        .map(|c| advance(&c.title, 12.5) + 45.)
        .sum::<f32>()
        < end - b.x - 10.;
    let mut x = b.x + 9.;
    let mut overflow = false;
    for c in &m.toolbar {
        let w = if captions {
            advance(&c.title, 12.5) + 40.
        } else {
            30.
        };
        if x + w > end - 31. {
            overflow = true;
            break;
        }
        let a = rect(x, b.y + 5., w, 31.);
        s.button(a, c, captions);
        x += w + 3.;
    }
    if overflow {
        let a = rect(x, b.y + 5., 29., 31.);
        s.hit(a, "toolbar-more", 6.);
        s.icon(a.square(15.), "more", "sub");
    }
    s.fill(b.inner(0., b.h - 1., b.w, 1.), "divider");
}

fn sidebar(s: &mut Scene, b: Bounds, m: &Model, offset: f32) {
    s.fill(b, "sidebar");
    let height = |c: &Command| {
        if c.group {
            30.
        } else if c.sub.is_empty() {
            32.
        } else {
            48.
        }
    };
    let max = (m.sidebar.iter().map(height).sum::<f32>() + 20. - b.h).max(0.);
    let top = offset.clamp(0., max);
    let mut y = b.y + 7. - top;
    s.clip(b);
    for c in &m.sidebar {
        let h = height(c);
        let r = rect(b.x + 6., y + 1., b.w - 13., h - 2.);
        y += h;
        if r.y >= b.bottom() {
            break;
        }
        if r.bottom() <= b.y {
            continue;
        }
        let mut dx = 9. + c.indent.min(10) as f32 * 13.;
        let available = r.w - if c.aux.is_empty() { 8. } else { 31. };
        if c.selected {
            s.round(r, 7., "selected", "")
        }
        if !c.disabled {
            s.hit(r, &c.id, 7.);
        }
        if !c.icon.is_empty() {
            let color = if c.selected {
                "accent"
            } else if !c.color.is_empty() {
                &c.color
            } else {
                "muted"
            };
            s.icon(
                r.inner(dx, 0., 15., if c.sub.is_empty() { r.h } else { 27. })
                    .square(15.),
                &c.icon,
                color,
            );
            dx += 22.;
        }
        let label = r.inner(
            dx,
            if c.group { 4. } else { 0. },
            available - dx,
            if c.sub.is_empty() { r.h } else { 26. },
        );
        let color = if c.selected {
            "accent"
        } else if c.disabled || c.group {
            "dim"
        } else {
            "text"
        };
        s.text(
            label,
            &c.title,
            if c.group { 11. } else { 12.6 },
            color,
            -1,
            c.group || c.selected,
        );
        if !c.sub.is_empty() {
            s.left(r.inner(dx, 23., available - dx, 19.), &c.sub, 11., "muted");
        }
        if !c.aux.is_empty() {
            let k = r.inner(r.w - 26., 0., 24., r.h).square(24.);
            s.hit(k, &c.aux, 5.);
            s.icon(
                k.square(14.),
                if c.group { "refresh" } else { "more" },
                "muted",
            );
        }
    }
    s.end_clip();
    s.scroll(
        Scroll {
            id: "sidebar".into(),
            rect: b,
            max,
            offset: top,
            ..Default::default()
        },
        false,
    );
    s.fill(b.inner(b.w - 1., 0., 1., b.h), "border");
    s.hit(b.inner(b.w - 3., 0., 6., b.h), "resize:sidebar", -1.);
}
fn pane(s: &mut Scene, mut b: Bounds, m: &Model, i: usize) {
    let p = &m.panes[i];
    if i == 1 {
        tabs(s, b.inner(0., 0., b.w, 42.), p, i);
        nav(s, b.inner(0., 42., b.w, 46.), p, i, m, false);
        b = b.inner(0., 88., b.w, b.h - 88.);
    }
    let status = b.inner(0., b.h - 28., b.w, 28.);
    s.fill(status, "soft");
    s.fill(status.inner(0., 0., b.w, 1.), "divider");
    s.left(
        status.inner(12., 0., b.w - 24., 28.),
        if !m.notice.is_empty() && i == m.active {
            &m.notice
        } else {
            &p.status
        },
        11.5,
        "muted",
    );
    let content = b.inner(0., 0., b.w, b.h - 28.);
    s.slot(if p.home { "home" } else { "files" }, i, content);
}
pub fn layout(req: &Request) -> Scene {
    let mut s = Scene::new();
    let b = req.slot.rect;
    let m = &req.model;
    s.fill(b, "card");
    tabs(&mut s, b.inner(0., 0., b.w, 42.), &m.panes[0], 0);
    nav(&mut s, b.inner(0., 42., b.w, 46.), &m.panes[0], 0, m, true);
    toolbar(&mut s, b.inner(0., 88., b.w, 42.), m);
    let side = if m.sidebar_width < 0. {
        0.
    } else if m.sidebar_width == 0. {
        232.
    } else {
        m.sidebar_width
    }
    .min(b.w * 0.44);
    let area = b.inner(0., 130., b.w, b.h - 130.);
    if side > 0. {
        sidebar(&mut s, area.inner(0., 0., side, area.h), m, req.offset)
    }
    let mut work = area.inner(side, 0., b.w - side, area.h);
    if m.preview.is_some() {
        let w = m.preview_width.max(208.).min(work.w * 0.53);
        s.slot("preview", 0, work.inner(work.w - w, 0., w, work.h));
        work.w -= w;
    }
    if m.panes.len() == 2 {
        let ratio = if m.ratio == 0. {
            0.5
        } else {
            m.ratio.clamp(0.2, 0.8)
        };
        let (a, line, c) = if m.rows {
            let h = (work.h - 6.) * ratio;
            (
                work.inner(0., 0., work.w, h),
                work.inner(0., h, work.w, 6.),
                work.inner(0., h + 6., work.w, work.h - h - 6.),
            )
        } else {
            let w = (work.w - 6.) * ratio;
            (
                work.inner(0., 0., w, work.h),
                work.inner(w, 0., 6., work.h),
                work.inner(w + 6., 0., work.w - w - 6., work.h),
            )
        };
        pane(&mut s, a, m, 0);
        pane(&mut s, c, m, 1);
        s.fill(line, "divider");
        s.hit(line, "resize:panes", -1.);
    } else {
        pane(&mut s, work, m, 0)
    }
    s
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_uses_two_independent_slots() {
        let mut r = Request::default();
        r.slot.rect = rect(0., 0., 1280., 800.);
        r.model.panes = vec![Pane::default(); 2];
        for rows in [false, true] {
            r.model.rows = rows;
            let s = layout(&r);
            s.validate().unwrap();
            assert_eq!(s.slots.len(), 2);
            let a = s.slots[0].rect;
            let b = s.slots[1].rect;
            assert!(a.w > 0. && a.h > 0. && b.w > 0. && b.h > 0.);
            assert_eq!(a.intersect(b).w * a.intersect(b).h, 0.);
        }
    }
}
