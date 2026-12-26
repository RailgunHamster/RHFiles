//! Touch-first chrome. Pane rectangles are supplied by the existing fold and
//! rotation controller, so split screens don't guess hinge or cutout geometry.
use rhfiles_ui_kit::*;
plugin!("ui-mobile", layout);

fn icon_button(s: &mut Scene, b: Bounds, i: usize, id: &str, icon: &str) {
    s.hit(b, format!("phone:{i}:{id}"), 10.);
    s.icon(b.square(21.), icon, "muted")
}
fn body(s: &mut Scene, b: Bounds, p: &Pane, i: usize) {
    let narrow = b.w < 255.;
    let header = b.inner(0., 0., b.w, if narrow { 49. } else { 58. });
    let mut y = header.bottom();
    s.fill(b, "background");
    let selecting = p.selected > 0;
    icon_button(
        s,
        header.inner(3., 0., 46., header.h),
        i,
        if selecting { "sel-close" } else { "btn-menu" },
        if selecting { "close" } else { "menu" },
    );
    let title = if selecting {
        format!("已选择 {} 项", p.selected)
    } else {
        p.title.clone()
    };
    s.text(
        header.inner(56., 0., b.w - if selecting { 117. } else { 145. }, header.h),
        &title,
        if narrow { 16. } else { 20. },
        "text",
        -1,
        true,
    );
    if selecting {
        let all = header.inner(b.w - 62., 2., 56., header.h - 4.);
        s.hit(all, format!("phone:{i}:sel-all"), 8.);
        s.center(all, "全选", 14., "accent");
    } else {
        icon_button(
            s,
            header.inner(b.w - 89., 0., 44., header.h),
            i,
            "btn-search",
            "search",
        );
        icon_button(
            s,
            header.inner(b.w - 46., 0., 44., header.h),
            i,
            "btn-overflow",
            "kebab",
        );
    }
    if p.tool.is_some() {
        s.slot("tool", i, rect(b.x, y, b.w, b.bottom() - y));
        return;
    }
    if !p.home {
        let path = rect(b.x + 10., y, b.w - 20., 45.);
        s.round(path, 11., "input", "border");
        icon_button(s, path.inner(0., 0., 42., 45.), i, "btn-home", "home");
        icon_button(s, path.inner(path.w - 42., 0., 42., 45.), i, "btn-up", "up");
        let area = path.inner(42., 0., path.w - 84., 45.);
        s.clip(area);
        let mut right = area.right();
        for c in p.crumbs.iter().rev() {
            let width = (advance(&c.title, 13.) + 14.).min(area.w);
            if right < area.right() && right - width < area.x {
                break;
            }
            let span = rect(right - width, y, width, 45.);
            s.hit(span, &c.id, 6.);
            s.text(
                span,
                &c.title,
                13.,
                if right == area.right() {
                    "accent"
                } else {
                    "sub"
                },
                0,
                right == area.right(),
            );
            if right - width - 10. > area.x
                && p.crumbs.first().map(|v| v.id.as_str()) != Some(&c.id)
            {
                s.icon(
                    rect(right - width - 10., path.cy() - 5., 10., 10.),
                    "forward",
                    "dim",
                );
            }
            right -= width + 10.;
        }
        if p.crumbs.is_empty() {
            s.left(area, &p.path, 13., "accent");
        }
        s.end_clip();
        y += 53.;
        if p.address {
            let jump = rect(b.x + 10., y, b.w - 20., 37.);
            s.round(jump, 9., "card", "border");
            s.hit(jump, format!("phone:{i}:path"), 8.);
            s.icon(
                jump.inner(14., 0., 16., 37.).square(16.),
                "devices",
                "muted",
            );
            s.left(
                jump.inner(40., 0., jump.w - 63., 37.),
                "输入电脑路径跳转",
                13.,
                "muted",
            );
            s.icon(
                jump.inner(jump.w - 26., 0., 16., 37.).square(13.),
                "forward",
                "accent",
            );
            y += 43.;
        }
    }
    let mut bottom = b.bottom();
    if !p.transfer.is_empty() {
        bottom -= 42.;
        let bar = rect(b.x, bottom, b.w, 42.);
        s.fill(bar, "card");
        let w = b.w / p.transfer.len() as f32;
        for (j, c) in p.transfer.iter().enumerate() {
            let btn = bar.inner(j as f32 * w + 4., 2., w - 8., 37.);
            s.round(btn, 9., "selected", "");
            if !c.disabled {
                s.hit(btn, &c.id, 9.);
            }
            let label = if w < 108. {
                if c.icon == "copy" {
                    "复制过去"
                } else {
                    "移过去"
                }
            } else {
                &c.title
            };
            s.center(btn, label, 12., if c.disabled { "dim" } else { "accent" });
        }
    }
    if !p.commands.is_empty() {
        let h = if narrow { 56. } else { 62. };
        bottom -= h;
        let tools = rect(b.x, bottom, b.w, h);
        s.fill(tools, "card");
        s.fill(tools.inner(0., 0., b.w, 1.), "border");
        let w = b.w / p.commands.len() as f32;
        for (j, c) in p.commands.iter().enumerate() {
            let btn = tools.inner(j as f32 * w, 0., w, h);
            if !c.disabled {
                s.hit(btn, &c.id, 10.);
            }
            let color = if c.disabled {
                "dim"
            } else if !c.color.is_empty() {
                &c.color
            } else if c.selected {
                "accent"
            } else {
                "muted"
            };
            s.icon(btn.inner(0., 6., w, 26.).square(21.), &c.icon, color);
            s.center(
                btn.inner(0., 32., w, 20.),
                &c.title,
                if w < 54. { 10. } else { 11.5 },
                color,
            );
        }
    }
    if !p.paste.is_empty() {
        bottom -= 60.;
        let bar = rect(b.x, bottom, b.w, 60.);
        s.fill(bar, "selected");
        s.text(
            bar.inner(12., 4., b.w - 115., 24.),
            &p.paste,
            13.,
            "accent",
            -1,
            true,
        );
        s.left(
            bar.inner(12., 29., b.w - 115., 21.),
            &p.paste_target,
            11.,
            "muted",
        );
        let paste = bar.inner(b.w - 101., 10., 58., 40.);
        if !p.paste_disabled {
            s.hit(paste, format!("phone:{i}:paste"), 10.);
        }
        s.round(
            paste,
            10.,
            if p.paste_disabled { "dim" } else { "accent" },
            "",
        );
        s.center(paste, "粘贴", 14., "white");
        icon_button(
            s,
            bar.inner(b.w - 42., 0., 42., 60.),
            i,
            "cancel-paste",
            "close",
        );
    }
    if !p.status.is_empty() && !p.home {
        bottom -= 26.;
        let status = rect(b.x, bottom, b.w, 26.);
        s.fill(status, "card");
        s.fill(status.inner(0., 0., b.w, 1.), "border");
        s.left(
            status.inner(12., 0., b.w - 24., 26.),
            &p.status,
            11.5,
            "muted",
        );
    }
    s.slot(
        if p.home { "home" } else { "files" },
        i,
        rect(b.x, y, b.w, bottom - y),
    );
}
pub fn layout(req: &Request) -> Scene {
    let mut s = Scene::new();
    let r = req.slot.rect;
    let m = &req.model;
    s.fill(r, "background");
    let mut regions = Vec::new();
    for (i, p) in m.panes.iter().enumerate() {
        let b = p
            .viewport
            .unwrap_or_else(|| {
                if m.panes.len() == 1 {
                    r
                } else if m.rows {
                    r.inner(0., i as f32 * (r.h + 8.) / 2., r.w, (r.h - 8.) / 2.)
                } else {
                    r.inner(i as f32 * (r.w + 8.) / 2., 0., (r.w - 8.) / 2., r.h)
                }
            })
            .intersect(r);
        regions.push(b);
        s.clip(b);
        body(&mut s, b, p, i);
        s.end_clip();
    }
    if let [a, b] = regions.as_slice() {
        let c = if m.rows {
            rect(r.cx() - 22., (a.bottom() + b.y) / 2. - 8., 44., 16.)
        } else {
            rect((a.right() + b.x) / 2. - 8., r.cy() - 22., 16., 44.)
        };
        s.round(c, 8., "soft", "border");
        s.hit(c, "split-menu", 6.);
        s.icon(
            c.square(13.),
            if m.rows { "more" } else { "kebab" },
            "muted",
        );
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn panes_on_either_side_of_hinge() {
        for rows in [true, false] {
            let mut r = Request::default();
            r.slot.rect = rect(0., 0., 740., 820.);
            r.model.phone = true;
            r.model.rows = rows;
            r.model.panes = vec![
                Pane {
                    home: true,
                    ..Default::default()
                },
                Pane::default(),
            ];
            let s = layout(&r);
            assert_eq!(s.slots.len(), 2);
            let b = s.slots[0].rect.intersect(s.slots[1].rect);
            assert_eq!(b.w * b.h, 0.);
            assert_eq!(s.slots[0].kind, "home");
            assert_eq!(s.slots[1].kind, "files");
            s.validate().unwrap();
        }
    }
}
