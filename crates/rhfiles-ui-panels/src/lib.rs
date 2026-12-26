//! Cordis home cards, navigation drawers, context commands and inspector.
use rhfiles_ui_kit::*;
mod preferences;
plugin!("ui-panels", layout);
pub fn layout(r: &Request) -> Scene {
    let mut s = Scene::new();
    let b = r.slot.rect;
    match r.slot.kind.as_str() {
        "home" => home(&mut s, b, r),
        "tool" => {
            if let Some(tool) = &r.pane().tool {
                tool_page(&mut s, b, r, tool)
            }
        }
        "preview" => {
            if let Some(panel) = &r.model.preview {
                preview(&mut s, b, r, panel)
            }
        }
        "drawer" => drawer(&mut s, b, r),
        "overlay" => {
            if let Some(panel) = &r.model.overlay {
                overlay(&mut s, b, r, panel)
            }
        }
        _ => (),
    }
    s
}
fn meter(s: &mut Scene, b: Bounds, c: &Command) {
    if let Some(p) = c.progress {
        s.round(b, 3., "divider", "");
        s.round(
            b.inner(0., 0., b.w * p.clamp(0., 1.), b.h),
            3.,
            if p > 0.9 { "danger" } else { "accent" },
            "",
        );
    }
}
fn home(s: &mut Scene, b: Bounds, r: &Request) {
    let phone = r.model.phone;
    let p = r.pane();
    let gap = if phone { 8. } else { 12. };
    let margin = if phone { 12. } else { 22. };
    let width = (b.w - margin * 2.).max(1.);
    let columns = if phone {
        if width < 280. {
            2
        } else if width > 580. {
            4
        } else {
            3
        }
    } else {
        ((width + gap) / 225.).floor().clamp(1., 6.) as usize
    };
    let cw = ((width + gap) / columns as f32 - gap).max(1.);
    let mut col = 0usize;
    let mut y = margin;
    let mut line: f32 = 0.;
    let mut layout = Vec::new();
    for c in &p.cards {
        let hero = matches!(c.aux.as_str(), "hero" | "index");
        let span = if hero || c.group {
            columns
        } else if c.aux == "wide" {
            columns.min(2)
        } else {
            1
        };
        let h = if c.group {
            29.
        } else if !phone {
            72.
        } else if hero {
            86.
        } else if c.aux == "category" {
            64.
        } else {
            89.
        };
        if col + span > columns || (col > 0 && line != h) {
            y += line + gap;
            col = 0;
            line = 0.;
        }
        layout.push((c, col, span, y, h));
        col += span;
        line = line.max(h);
    }
    let max = (y + line + margin - b.h).max(0.);
    let offset = r.offset.clamp(0., max);
    s.clip(b);
    for (c, col, span, top, h) in layout {
        let a = b.inner(
            margin + col as f32 * (cw + gap),
            top - offset,
            span as f32 * (cw + gap) - gap,
            h,
        );
        if a.y >= b.bottom() || a.bottom() <= b.y {
            continue;
        }
        if c.group {
            s.text(a, &c.title, 14., "sub", -1, true);
            continue;
        }
        let hero = matches!(c.aux.as_str(), "hero" | "wide");
        let color = if c.color.is_empty() {
            "accent"
        } else {
            &c.color
        };
        s.round(
            a,
            if phone { 14. } else { 9. },
            if hero { "selected" } else { "card" },
            if hero { "accentSoft" } else { "border" },
        );
        if !c.disabled {
            s.hit(a, &c.id, 10.);
        }
        if !phone || hero || c.aux == "index" {
            let ismall = a.w < 180.;
            let width = if ismall { 43. } else { 65. };
            let icon = a
                .inner(if ismall { 5. } else { 13. }, 8., width - 20., a.h - 21.)
                .square(if ismall { 29. } else { 42. });
            s.round(icon, 10., if hero { "card" } else { "soft" }, "border");
            s.icon(icon.square(if ismall { 18. } else { 23. }), &c.icon, color);
            let area = a.inner(width, 0., a.w - width - 8., a.h);
            s.text(
                area.inner(0., h * 0.14, area.w, h * 0.32),
                &c.title,
                if ismall {
                    12.
                } else if hero {
                    15.
                } else {
                    13.
                },
                "text",
                -1,
                true,
            );
            s.left(
                area.inner(0., h * 0.46, area.w, h * 0.26),
                &c.sub,
                11.,
                "muted",
            );
            meter(s, a.inner(14., h - 15., a.w - 28., 5.), c);
        } else if c.aux == "category" && a.w >= 96. {
            let icon = a.inner(8., (h - 35.) / 2., 35., 35.);
            s.round(icon, 10., "soft", "");
            s.icon(icon.square(20.), &c.icon, color);
            s.text(
                a.inner(50., 0., a.w - 54., a.h),
                &c.title,
                12.5,
                "text",
                -1,
                true,
            );
        } else {
            let icon = a.inner(0., 7., a.w, 34.).square(34.);
            s.round(icon, 10., "soft", "");
            s.icon(icon.square(20.), &c.icon, color);
            s.text(
                a.inner(4., 41., a.w - 8., 21.),
                &c.title,
                12.5,
                "text",
                0,
                true,
            );
            if h >= 80. {
                s.center(a.inner(5., 61., a.w - 10., 19.), &c.sub, 10., "muted");
            }
        }
    }
    s.end_clip();
    s.scroll(
        Scroll {
            id: format!("home:{}", r.slot.pane),
            rect: b,
            max,
            offset,
            ..Default::default()
        },
        phone,
    );
}
fn preview(s: &mut Scene, b: Bounds, r: &Request, p: &Panel) {
    s.fill(b, "background");
    s.fill(b.inner(0., 0., 1., b.h), "divider");
    s.hit(b.inner(-2., 0., 6., b.h), "resize:preview", -1.);
    let header = b.inner(1., 0., b.w - 1., 38.);
    s.fill(header, "soft");
    s.icon(
        header.inner(13., 0., 14., 38.).square(14.),
        "image",
        "accent",
    );
    s.text(
        header.inner(36., 0., b.w - 110., 38.),
        r.model.label("preview"),
        12.5,
        "sub",
        -1,
        true,
    );
    for (i, id) in ["expand", "close"].iter().enumerate() {
        let a = b.inner(b.w - 68. + i as f32 * 32., 4., 30., 30.);
        s.hit(a, format!("preview:{id}"), 5.);
        s.icon(a.square(14.), id, "muted");
    }
    let name = b.inner(11., 39., b.w - 22., 39.);
    s.left(name, &p.title, 12., "sub");
    s.hit(name, "preview:open", 6.);
    s.fill(b.inner(0., 78., b.w, 1.), "divider");
    let area = b.inner(12., 93., b.w - 24., b.h - 110.);
    s.round(area, 8., "card", "border");
    if !p.image.is_empty() {
        s.image(area.pad(7.), &p.image, "image");
        s.hit(area, "preview:open", 8.);
    } else if p.items.is_empty() {
        s.center(area.pad(8.), &p.subtitle, 12.5, "dim");
    } else {
        options(s, area.pad(7.), "preview", &p.items, r.offset, false);
    }
}
fn drawer(s: &mut Scene, b: Bounds, r: &Request) {
    let i = r.slot.pane;
    let p = r.pane();
    let width = (b.w * 0.84).min(335.);
    let a = rect(b.x - width * (1. - r.drawer.clamp(0., 1.)), b.y, width, b.h);
    s.clip(b);
    s.fill(b, "veil");
    s.hit(b, format!("drawer-close:{i}"), -1.);
    s.fill(a, "card");
    s.hit(a, "shield", -1.);
    s.text(
        a.inner(21., 4., a.w - 73., 58.),
        "RHFiles",
        20.,
        "text",
        -1,
        true,
    );
    let more = a.inner(a.w - 52., 6., 44., 44.);
    s.hit(more, format!("phone:{i}:drawer-more"), 10.);
    s.icon(more.square(21.), "kebab", "muted");
    options(
        s,
        a.inner(8., 63., a.w - 16., a.h - 68.),
        &format!("drawer:{i}"),
        &p.drawer,
        r.offset,
        true,
    );
    s.end_clip();
}
fn tool_page(s: &mut Scene, b: Bounds, r: &Request, tool: &Panel) {
    let tabs = tool
        .items
        .iter()
        .take_while(|c| c.group && c.icon == "section")
        .count();
    let cols = ((b.w / 106.).floor() as usize).clamp(2, 6);
    let h = tabs.div_ceil(cols) as f32 * 34.;
    let w = (b.w - 16.) / cols as f32;
    for (j, c) in tool.items[..tabs].iter().enumerate() {
        let button = b
            .inner(8. + (j % cols) as f32 * w, (j / cols) as f32 * 34., w, 34.)
            .pad(2.);
        s.round(
            button,
            9.,
            if c.selected { "selected" } else { "card" },
            "divider",
        );
        s.center(
            button.pad(2.),
            &c.title,
            12.,
            if c.selected { "accent" } else { "sub" },
        );
        s.hit(button, &c.id, 9.);
    }
    let body = b.inner(10., h + 8., b.w - 20., b.h - h - 16.);
    s.round(body, 13., "card", "divider");
    options(
        s,
        body.pad(5.),
        &format!("tool:{}", r.slot.pane),
        &tool.items[tabs..],
        r.offset,
        true,
    );
}
fn options(s: &mut Scene, b: Bounds, id: &str, items: &[Command], scroll: f32, phone: bool) {
    let height = |c: &Command| {
        if c.group && c.title.is_empty() {
            9.
        } else if c.group {
            if phone {
                34.
            } else {
                25.
            }
        } else if !c.sub.is_empty() {
            53.
        } else if phone {
            46.
        } else {
            31.
        }
    };
    let max = (items.iter().map(height).sum::<f32>() - b.h).max(0.);
    let offset = scroll.clamp(0., max);
    let mut y = b.y - offset;
    s.clip(b);
    for c in items {
        let h = height(c);
        let a = rect(b.x, y, b.w, h);
        y += h;
        if a.y >= b.bottom() || a.bottom() < b.y {
            continue;
        }
        if c.group && c.title.is_empty() {
            s.fill(a.inner(4., 4., a.w - 8., 1.), "divider");
            continue;
        }
        if c.selected {
            s.round(a, 6., "selected", "");
        }
        if !c.disabled {
            s.hit(a, &c.id, 6.)
        }
        let color = if c.disabled || c.group {
            "dim"
        } else if c.selected {
            "accent"
        } else if c.color.is_empty() {
            "text"
        } else {
            &c.color
        };
        let mut dx = if phone { 15. } else { 10. };
        if !c.icon.is_empty() {
            s.icon(
                a.inner(dx, 0., 20., h)
                    .square(if phone { 20. } else { 15. }),
                &c.icon,
                color,
            );
            dx += if phone { 34. } else { 26. };
        }
        let width = a.w - dx - if c.aux.is_empty() { 8. } else { 38. };
        let sz = if c.group {
            11.
        } else if phone {
            14.
        } else {
            12.5
        };
        s.text(
            a.inner(dx, 0., width, if c.sub.is_empty() { h } else { 30. }),
            &c.title,
            sz,
            color,
            -1,
            c.group || c.selected,
        );
        if !c.sub.is_empty() {
            s.left(a.inner(dx, 26., width, 20.), &c.sub, 11., "muted")
        }
        if !c.aux.is_empty() {
            let action = a.inner(a.w - 37., 0., 36., h).square(34.);
            if c.aux != "submenu" {
                s.hit(action, &c.aux, 6.)
            }
            s.icon(
                action.square(16.),
                if c.aux == "submenu" {
                    "forward"
                } else if c.aux.contains(":remove-history-") {
                    "close"
                } else if c.group {
                    "refresh"
                } else {
                    "kebab"
                },
                "muted",
            );
        }
    }
    s.end_clip();
    s.scroll(
        Scroll {
            id: id.into(),
            rect: b,
            max,
            offset,
            ..Default::default()
        },
        phone,
    );
}
fn overlay(s: &mut Scene, b: Bounds, r: &Request, p: &Panel) {
    if p.kind == "settings" {
        return preferences::draw(s, b, r, p);
    }
    let phone = r.model.phone;
    let dialog = p.kind != "menu";
    let w = if phone {
        b.w.min(570.)
    } else if dialog {
        b.w.min(685.)
    } else {
        p.items
            .iter()
            .map(|c| advance(&c.title, 12.5) + 91.)
            .fold(215., f32::max)
            .min(480.)
            .min(b.w)
    };
    let head = if p.title.is_empty() { 0. } else { 46. };
    let h = (head
        + 12.
        + p.items
            .iter()
            .map(|c| {
                if !c.sub.is_empty() {
                    53.
                } else if c.group && c.title.is_empty() {
                    9.
                } else if phone {
                    46.
                } else {
                    31.
                }
            })
            .sum::<f32>())
    .min(b.h * 0.9);
    let a = if phone {
        rect(b.cx() - w / 2., b.bottom() - h, w, h)
    } else if dialog {
        rect(b.cx() - w / 2., b.cy() - h / 2., w, h)
    } else {
        rect(
            p.x.clamp(b.x, (b.right() - w).max(b.x)),
            p.y.clamp(b.y, (b.bottom() - h).max(b.y)),
            w,
            h,
        )
    };
    s.hit(b, "dismiss", -1.);
    if dialog || phone {
        s.fill(b, "veil");
    }
    s.round(a, 12., "card", "border");
    s.hit(a, "shield", -1.);
    if head > 0. {
        s.text(
            a.inner(16., 0., a.w - 65., head),
            &p.title,
            15.,
            "text",
            -1,
            true,
        );
        let x = a.inner(a.w - 41., 5., 35., 35.);
        s.hit(x, "dismiss", 6.);
        s.icon(x.square(16.), "close", "muted");
    }
    options(
        s,
        a.inner(6., 6. + head, w - 12., h - 12. - head),
        "overlay",
        &p.items,
        r.offset,
        phone,
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn menu_never_spills_past_viewport() {
        let r = Request {
            slot: Slot {
                kind: "overlay".into(),
                pane: 0,
                rect: rect(0., 0., 360., 320.),
            },
            model: Model {
                panes: vec![Pane::default()],
                overlay: Some(Panel {
                    kind: "menu".into(),
                    x: 355.,
                    y: 315.,
                    items: vec![Command::new("copy", "copy", "copy"); 50],
                    ..Default::default()
                }),
                ..Default::default()
            },
            ..Default::default()
        };
        let s = layout(&r);
        s.validate().unwrap();
        let v = &s.scrolls[0];
        assert!(v.rect.right() <= 360. && v.rect.bottom() <= 320. && v.max > 0.);
    }
}
