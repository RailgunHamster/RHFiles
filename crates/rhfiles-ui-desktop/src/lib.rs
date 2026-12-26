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
        .map(|tab| (advance(&tab.title, 12.) + 58.).clamp(96., 310.))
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
        let a = rect(x, b.y + 8., w, b.h - 12.);
        s.round(a, 9., if tab.selected { "card" } else { "soft" }, "border");
        if tab.selected {
            s.round(a.inner(2., 0., w - 4., 2.), 2., "accent", "")
        }
        s.hit(a, &tab.id, 8.);
        let c = if tab.selected { "text" } else { "muted" };
        let mut left = 13.;
        if !tab.icon.is_empty() {
            s.icon(a.inner(left, 0., 13., a.h).square(13.), &tab.icon, "accent");
            left += 17.;
        }
        s.text(
            a.inner(left, 0., w - left - 28., a.h),
            &tab.title,
            12.,
            c,
            -1,
            false,
        );
        if !tab.aux.is_empty() {
            let close = a.inner(w - 31., 5., 20., 20.);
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
    let new_tab = rect(x + 4., b.y + 7., 27., 28.);
    s.hit(new_tab, format!("newtab:{i}"), 6.);
    s.icon(new_tab.square(15.), "plus", "muted");
    s.end_clip();
}

fn nav(s: &mut Scene, b: Bounds, p: &Pane, i: usize, m: &Model, search: bool) {
    s.fill(b, "card");
    let nav_width = if b.w >= 490. { 129. } else { 96. };
    let nav = b.inner(10., 3., nav_width, 36.);
    s.round(nav, 9., "soft", "divider");
    let bw = (nav.w - 6.) / 4.;
    for (j, k) in ["back", "forward", "up", "home"].iter().enumerate() {
        let a = nav.inner(3. + j as f32 * bw, 3., bw, 30.);
        s.hit(a, format!("nav:{i}:{k}"), 5.);
        s.icon(a.square(14.), k, "sub");
    }
    let sw = if search {
        (b.w * 0.275).clamp(160., 360.)
    } else {
        0.
    };
    let address = rect(
        nav.right() + 8.,
        nav.y + 1.,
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
        let a = rect(address.right() + 8., address.y, sw, 34.);
        s.round(a, 8., "input", "border");
        s.hit(a, "search", -1.);
        s.icon(a.inner(8., 0., 14., 34.).square(14.), "search", "dim");
        let mut reserve = 119.;
        if let Some(chip) = m
            .labels
            .get("searchEngine")
            .filter(|v| !v.is_empty() && a.w > 270.)
        {
            let w = (advance(chip, 11.) + 14.).min(a.w * 0.38);
            let tag = a.inner(a.w - 89. - w, 7., w, 20.);
            s.round(tag, 10., "soft", "");
            s.center(tag, chip, 11., "sub");
            reserve += w + 4.;
        }
        s.left(
            a.inner(29., 0., a.w - reserve, 34.),
            if m.search.is_empty() {
                &m.search_hint
            } else {
                &m.search
            },
            12.,
            if m.search.is_empty() { "dim" } else { "text" },
        );
        for (j, k) in ["scope", "mode", "help"].iter().enumerate() {
            let bt = a.inner(a.w - 84. + j as f32 * 27., 6., 22., 22.);
            s.hit(bt, format!("search:{k}"), 5.);
            if m.labels.contains_key(&format!("active-{k}")) {
                s.round(bt, 6., "selected", "");
            }
            let value = m.labels.get(&format!("search-{k}")).map(String::as_str);
            if *k == "mode" {
                s.center(bt, value.unwrap_or("Ab"), 10., "sub");
            } else {
                s.icon(
                    bt.square(12.),
                    value.unwrap_or(if *k == "scope" { "folderLine" } else { "help" }),
                    "muted",
                );
            }
        }
    }
    s.fill(b.inner(0., b.h - 1., b.w, 1.), "divider");
}

fn toolbar(s: &mut Scene, b: Bounds, m: &Model) {
    s.fill(b, "card");
    let mut end = b.right() - 10.;
    for t in m
        .tools
        .iter()
        .rev()
        .filter(|t| !t.id.starts_with("layout:"))
    {
        s.button(rect(end - 30., b.cy() - 15., 30., 30.), t, false);
        end -= 33.;
    }
    let count = m
        .tools
        .iter()
        .filter(|t| t.id.starts_with("layout:"))
        .count();
    if count > 0 {
        s.fill(rect(end - 5., b.cy() - 10., 1., 20.), "divider");
        let w = 28. * count as f32 + 5.;
        end -= w + 12.;
        s.round(rect(end, b.cy() - 16., w, 32.), 9., "soft", "divider");
        for (j, t) in m
            .tools
            .iter()
            .filter(|t| t.id.starts_with("layout:"))
            .enumerate()
        {
            s.button(
                rect(end + 3. + j as f32 * 28., b.cy() - 13.5, 27., 27.),
                t,
                false,
            );
        }
    }
    let sep = |c: &Command| matches!(c.id.as_str(), "toolbar:cut" | "toolbar:sort");
    let selection = m.labels.get("selection").filter(|v| !v.is_empty());
    let selection_w = selection.map_or(0., |v| advance(v, 11.5) + 24.);
    let captions = m
        .toolbar
        .iter()
        .map(|c| advance(&c.title, 12.) + 43. + if sep(c) { 12. } else { 0. })
        .sum::<f32>()
        < end - b.x - 10. - selection_w;
    let mut x = b.x + 10.;
    for c in &m.toolbar {
        let w = if captions {
            advance(&c.title, 12.) + 40.
        } else {
            30.
        };
        if x + w + if sep(c) { 12. } else { 0. } > end - 31. {
            let a = rect(x.min(end - 30.), b.cy() - 15., 29., 30.);
            s.hit(a, "toolbar-more", 6.);
            s.icon(a.square(15.), "more", "sub");
            break;
        }
        if captions && c.id == "toolbar:cut" && selection.is_some() {
            let pill = rect(x, b.cy() - 12., selection_w - 4., 24.);
            s.round(pill, 12., "selected", "accentSoft");
            s.center(pill, selection.map_or("", String::as_str), 11.5, "accent");
            x += selection_w;
        } else if sep(c) {
            s.fill(rect(x + 4., b.cy() - 9., 1., 18.), "divider");
            x += 12.;
        }
        let a = rect(x, b.cy() - 16., w, 32.);
        if c.group && !c.selected {
            s.round(a, 7., "soft", "");
        }
        s.button(a, c, captions);
        x += w + 3.;
    }
    s.fill(b.inner(0., b.h - 1., b.w, 1.), "divider");
}

fn sidebar(s: &mut Scene, b: Bounds, m: &Model, offset: f32) {
    s.fill(b, "sidebar");
    let modes = m
        .sidebar
        .iter()
        .filter(|c| c.id.starts_with("side-mode:"))
        .count();
    let mut y = 10. + if modes > 0 { 33. } else { 0. };
    let mut previous_child = false;
    let mut layout = Vec::new();
    for c in m.sidebar.iter().filter(|c| !c.id.starts_with("side-mode:")) {
        let note = c.id.starts_with("side-note:");
        let child = c.id.starts_with("side-child:");
        let grip = m.labels.get(&format!("grip-{}", c.id));
        let wrap = note && advance(&c.title, 11.) > b.w - 44.;
        if c.group || grip.is_some() || child && !previous_child {
            y += 8.;
        }
        let h = if c.group && !c.aux.is_empty() {
            32.
        } else if wrap {
            40.
        } else if c.group || note {
            26.
        } else if child {
            35.
        } else if c.sub.is_empty() {
            31.
        } else {
            48.
        };
        layout.push((c, y, h, grip, wrap));
        y += h;
        previous_child = child;
    }
    let max = (y + 10. - b.h).max(0.);
    let top = offset.clamp(0., max);
    s.clip(b);
    if modes > 0 {
        let bar = b.inner(10., 10. - top, b.w - 21., 33.);
        s.round(bar, 8., "soft", "divider");
        let w = (bar.w - 6.) / modes as f32;
        for (j, c) in m
            .sidebar
            .iter()
            .filter(|c| c.id.starts_with("side-mode:"))
            .enumerate()
        {
            let a = bar.inner(3. + w * j as f32, 4., w - 1., 25.);
            if c.selected {
                s.round(a, 6., "card", "");
            }
            s.hit(a, &c.id, 6.);
            let title = c.title.trim_start_matches('🌲').trim();
            if title != c.title {
                s.icon(a.inner(5., 0., 16., a.h).square(12.), "folderLine", "muted");
            }
            s.text(
                a.inner(
                    if title == c.title { 0. } else { 11. },
                    0.,
                    a.w - if title == c.title { 0. } else { 11. },
                    a.h,
                ),
                title,
                11.,
                if c.selected { "accent" } else { "sub" },
                0,
                c.selected,
            );
        }
    }
    for (c, y, h, grip, wrap) in layout {
        let r = b.inner(6., y - top, b.w - 13., h);
        if r.y >= b.bottom() {
            break;
        }
        if r.bottom() <= b.y {
            continue;
        }
        let note = c.id.starts_with("side-note:");
        let child = c.id.starts_with("side-child:");
        if c.selected {
            s.round(r, 6., "selected", "");
        }
        if !c.disabled {
            s.hit(r, &c.id, 6.);
        }
        if child {
            s.fill(r.inner(18., 0., 1., r.h), "divider");
            s.icon(r.inner(r.w - 29., 0., 10., h).square(10.), "forward", "dim");
        }
        let mut dx = if child {
            37.
        } else if note {
            14.
        } else {
            9. + c.indent.min(10) as f32 * 13.
        };
        if !c.icon.is_empty() {
            s.icon(
                r.inner(dx, 0., 16., h)
                    .square(if child { 16. } else { 14. }),
                &c.icon,
                if c.color.is_empty() {
                    "muted"
                } else {
                    &c.color
                },
            );
            dx += if child { 25. } else { 23. };
        }
        let mut right = r.w - 7.;
        if let Some(id) = grip {
            let a = r.inner(r.w - 20., 0., 18., h);
            s.hit(a, id, 5.);
            for x in [-2., 2.] {
                for y in [-4., 0., 4.] {
                    s.round(
                        rect(a.cx() + x - 1., a.cy() + y - 1., 2., 2.),
                        1.,
                        "dim",
                        "",
                    );
                }
            }
            right -= 20.;
        }
        if !c.aux.is_empty() {
            let k = r.inner(right - 25., 0., 24., h).square(24.);
            s.hit(k, &c.aux, 5.);
            s.icon(
                k.square(14.),
                if c.group { "refresh" } else { "more" },
                "muted",
            );
            right -= 27.;
        } else if child {
            right -= 23.;
        }
        let width = (right - dx).max(1.);
        let ink = if c.selected {
            "accent"
        } else if c.group || note || c.disabled {
            "dim"
        } else {
            "text"
        };
        if wrap {
            let split = c
                .title
                .char_indices()
                .find(|(idx, _)| advance(&c.title[..*idx], 11.) > width - 11.)
                .map_or(c.title.len(), |(idx, _)| idx);
            s.left(r.inner(dx, 2., width, 17.), &c.title[..split], 11., ink);
            s.left(r.inner(dx, 19., width, 17.), &c.title[split..], 11., ink);
        } else {
            s.text(
                r.inner(dx, 0., width, if c.sub.is_empty() { h } else { 25. }),
                &c.title,
                if c.group || note { 11. } else { 12.5 },
                ink,
                -1,
                c.group || c.selected,
            );
        }
        if !c.sub.is_empty() {
            s.left(r.inner(dx, 23., width, 19.), &c.sub, 11., "muted");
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
        nav(s, b.inner(0., 42., b.w, 42.), p, i, m, false);
        b = b.inner(0., 84., b.w, b.h - 84.);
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
    nav(&mut s, b.inner(0., 42., b.w, 42.), &m.panes[0], 0, m, true);
    toolbar(&mut s, b.inner(0., 84., b.w, 38.), m);
    let side = if m.sidebar_width < 0. {
        0.
    } else if m.sidebar_width == 0. {
        232.
    } else {
        m.sidebar_width
    }
    .min(b.w * 0.44);
    let area = b.inner(0., 122., b.w, b.h - 122.);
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
