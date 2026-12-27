//! Touch-first chrome. Pane rectangles are supplied by the existing fold and
//! rotation controller, so split screens don't guess hinge or cutout geometry.
use rhfiles_ui_kit::*;
plugin!("ui-mobile", layout);

fn icon_button(s: &mut Scene, b: Bounds, i: usize, id: &str, icon: &str) {
    s.hit(b, format!("phone:{i}:{id}"), 10.);
    s.icon(b.square(24.), icon, "muted")
}
// A live job uses the existing command schema, so an installed host can
// receive the mobile layout and its matching bridge as a Cordis update.
fn task_card(s: &mut Scene, area: Bounds, task: &Command) -> f32 {
    let compact = area.h < 165. || area.w < 255.;
    let height = (if compact { 50_f32 } else { 72. }).min(area.h);
    let top = area.bottom() - height;
    let card = rect(area.x + 8., top + 3., area.w - 16., height - 6.);
    s.hit(card, &task.id, 10.);
    s.round(card, 12., "card", "border");
    let end = card.w - 28.;
    let line = if compact { card.h - 9. } else { 25. };
    let title_y = if compact { 2. } else { 5. };
    let compact_label = if compact && task.aux.is_empty() {
        task.progress
            .map(|n| format!("{}%", (n.clamp(0., 1.) * 100.).floor() as u32))
    } else {
        None
    };
    let label = compact_label.as_deref().unwrap_or(&task.aux);
    let badge = if label.is_empty() { 0. } else { 62. };
    let start = if compact { 10. } else { 37. };
    if !compact {
        s.icon(
            card.inner(10., title_y, 20., line).square(19.),
            "tasks",
            "accent",
        );
    }
    s.text(
        card.inner(start, title_y, end - start - badge, line),
        &task.title,
        13.,
        "text",
        -1,
        true,
    );
    if badge > 0. {
        let b = card.inner(
            end - badge + 2.,
            title_y + (line - 20.) / 2.,
            badge - 4.,
            20.,
        );
        s.round(b, 10., "selected", "");
        s.center(b, label, 11., "accent");
    }
    s.icon(
        card.inner(end, title_y, 22., line).square(14.),
        "forward",
        "muted",
    );
    if !compact {
        s.left(
            card.inner(12., 30., card.w - 24., 20.),
            &task.sub,
            12.,
            "muted",
        );
    }
    if let Some(value) = task.progress {
        let track = card.inner(12., card.h - 10., card.w - 24., 4.);
        s.round(track, 2., "border", "");
        s.round(
            track.inner(0., 0., track.w * value.clamp(0., 1.), track.h),
            2.,
            "accent",
            "",
        );
    }
    top
}
fn body(s: &mut Scene, b: Bounds, p: &Pane, i: usize, m: &Model) {
    let rail = m.labels.contains_key(&format!("rail-{i}"));
    let button_icon = |s: &mut Scene, b: Bounds, i: usize, id: &str, icon: &str| {
        let key = format!("phone-{i}-{id}");
        icon_button(s, b, i, id, m.labels.get(&key).map_or(icon, String::as_str));
    };
    let narrow = b.w <= 320.;
    let selecting = p.selected > 0;
    let header = b.inner(0., 0., b.w, if selecting { 56. } else { 58. });
    let button = if narrow { 44. } else { 48. };
    let inset = if narrow { 4. } else { 8. };
    let gap = if narrow { 2. } else { 4. };
    let start = if rail && !selecting {
        16.
    } else if narrow {
        54.
    } else {
        68.
    };
    let search_x = b.w - inset - 2. * button - gap;
    let mut y = header.bottom();
    s.fill(b, "background");
    if selecting {
        s.fill(header, "selected");
    }
    if !rail || selecting {
        button_icon(
            s,
            header.inner(inset, 0., button, header.h),
            i,
            if selecting { "sel-close" } else { "btn-menu" },
            if selecting { "close" } else { "menu" },
        );
    }
    let title = if selecting {
        format!("已选择 {} 项", p.selected)
    } else {
        p.title.clone()
    };
    s.text(
        header.inner(
            start,
            0.,
            (if selecting {
                b.w - 62.
            } else if p.tool.is_some() {
                b.w - inset - button - gap
            } else {
                search_x - gap
            } - start)
                .max(0.),
            header.h,
        ),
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
        if p.tool.is_none() {
            button_icon(
                s,
                header.inner(search_x, 0., button, header.h),
                i,
                "btn-search",
                "search",
            );
        }
        button_icon(
            s,
            header.inner(b.w - inset - button, 0., button, header.h),
            i,
            "btn-overflow",
            "kebab",
        );
    }
    let task_id = format!("phone:{i}:native-task-chip");
    let task = m.tools.iter().find(|cmd| cmd.id == task_id);
    if p.tool.is_some() {
        let bottom = task.map_or(b.bottom(), |cmd| {
            task_card(s, rect(b.x, y, b.w, b.bottom() - y), cmd)
        });
        s.slot("tool", i, rect(b.x, y, b.w, bottom - y));
        return;
    }
    if !p.home {
        let path = rect(b.x + 10., y, b.w - 20., 45.);
        s.round(path, 11., "input", "border");
        button_icon(s, path.inner(0., 0., 42., 45.), i, "btn-home", "home");
        button_icon(s, path.inner(path.w - 42., 0., 42., 45.), i, "btn-up", "up");
        let area = path.inner(42., 0., path.w - 84., 45.);
        s.clip(area);
        // Anchor short paths next to Home and keep the leaf visible on overflow.
        // Choose the visible suffix once, then paint it from left to right.
        // Subtracting estimated widths from the total could drop the root
        // hit target when fractional glyph advances rounded below area.x.
        let mut visible = Vec::new();
        let mut used = 0.;
        for c in p.crumbs.iter().rev() {
            let width = (advance(&c.title, 13.) + 14.).min(area.w);
            if !visible.is_empty() && used + 10. + width > area.w {
                break;
            }
            if !visible.is_empty() {
                used += 10.;
            }
            visible.push((c, width));
            used += width;
        }
        let mut left = area.x;
        for (j, (c, width)) in visible.into_iter().enumerate().rev() {
            if left >= area.x + 10. {
                s.icon(rect(left - 10., path.cy() - 5., 10., 10.), "forward", "dim");
            }
            let span = rect(left, y, width, 45.);
            s.hit(span, &c.id, 6.);
            s.text(
                span,
                &c.title,
                13.,
                if j == 0 { "accent" } else { "sub" },
                0,
                j == 0,
            );
            left += width + 10.;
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
            s.icon(btn.inner(0., 9., w, 26.).square(24.), &c.icon, color);
            s.center(
                btn.inner(0., 35., w, 20.),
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
    if let Some(cmd) = task {
        bottom = task_card(s, rect(b.x, y, b.w, bottom - y), cmd);
    } else if !p.status.is_empty() && !p.home {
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
        if m.labels.contains_key(&format!("rail-{i}")) {
            let width = m.sidebar_width.clamp(0., b.x);
            s.slot("drawer", i, rect(b.x - width, b.y, width, b.h));
        }
        regions.push(b);
        s.clip(b);
        body(&mut s, b, p, i, m);
        s.end_clip();
    }
    if let [a, b] = regions.as_slice() {
        let c = if m.rows {
            rect(r.cx() - 22., (a.bottom() + b.y) / 2. - 8., 44., 16.)
        } else {
            rect((a.right() + b.x) / 2. - 8., r.cy() - 22., 16., 44.)
        };
        s.hit(c, "split-menu", 6.);
        let handle = if m.rows {
            rect(c.cx() - 14., c.cy() - 1.5, 28., 3.)
        } else {
            rect(c.cx() - 1.5, c.cy() - 14., 3., 28.)
        };
        s.round(handle, 2., "muted", "");
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn task_chip_uses_only_the_space_between_content_and_actions() {
        let id = "phone:0:native-task-chip";
        for (w, h) in [(390., 844.), (320., 380.), (211., 560.)] {
            for home in [true, false] {
                let mut r = Request::default();
                r.slot.rect = rect(0., 0., w, h);
                r.model.phone = true;
                r.model.panes = vec![Pane {
                    home,
                    paste: "已复制".into(),
                    commands: vec![Command::new("delete", "删除", "trash")],
                    ..Default::default()
                }];
                let slot = |s: &Scene| {
                    s.slots
                        .iter()
                        .find(|x| x.kind == if home { "home" } else { "files" })
                        .unwrap()
                        .rect
                };
                let before = layout(&r);
                r.model.tools.push(Command {
                    id: id.into(),
                    title: "正在复制".into(),
                    sub: "2/5 项".into(),
                    aux: "排队 +1".into(),
                    progress: Some(0.4),
                    ..Default::default()
                });
                let s = layout(&r);
                let hit = |name: &str| {
                    s.draw
                        .iter()
                        .find_map(|op| match op {
                            Paint::Hit(b, n, _) if n == name => Some(*b),
                            _ => None,
                        })
                        .unwrap()
                };
                let task = hit(id);
                assert!(task.h >= 44. && task.x >= 0. && task.right() <= w);
                assert!(slot(&s).h > 0. && slot(&s).bottom() <= task.y);
                assert!(task.bottom() <= hit("phone:0:cancel-paste").y);
                assert!(task.bottom() <= hit("delete").y);
                assert!(slot(&before).h > slot(&s).h);
                assert!(!before
                    .draw
                    .iter()
                    .any(|op| matches!(op, Paint::Hit(_,n,_) if n==id)));
            }
        }
    }
    #[test]
    fn short_breadcrumb_keeps_root_and_leaf_tappable() {
        for w in [320., 360., 411.43, 560.] {
            let mut r = Request::default();
            r.slot.rect = rect(0., 0., w, 800.);
            r.model.phone = true;
            r.model.panes = vec![Pane {
                crumbs: vec![
                    Command::new("parent", "下载", ""),
                    Command::new("leaf", "WorkspaceTest", ""),
                ],
                ..Default::default()
            }];
            let s = layout(&r);
            let hit = |name: &str| {
                s.draw
                    .iter()
                    .find_map(|op| match op {
                        Paint::Hit(b, id, _) if id == name => Some(*b),
                        _ => None,
                    })
                    .unwrap()
            };
            let root = hit("parent");
            let leaf = hit("leaf");
            assert_eq!(root.x, 52.);
            assert!(root.right() < leaf.x && leaf.right() <= w - 52.);
        }
    }
    #[test]
    fn overflowing_path_starts_at_home_and_keeps_leaf() {
        let mut r = Request::default();
        r.slot.rect = rect(0., 0., 320., 800.);
        r.model.phone = true;
        r.model.panes = vec![Pane {
            crumbs: vec![
                Command::new("root", &"long".repeat(24), ""),
                Command::new("parent", "photos", ""),
                Command::new("leaf", "today", ""),
            ],
            ..Default::default()
        }];
        let s = layout(&r);
        let hits: Vec<_> = s
            .draw
            .iter()
            .filter_map(|op| match op {
                Paint::Hit(b, id, _) if matches!(id.as_str(), "root" | "parent" | "leaf") => {
                    Some((id.as_str(), b.x))
                }
                _ => None,
            })
            .collect();
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0], ("parent", 52.));
        assert_eq!(hits[1].0, "leaf");
        assert!(hits[1].1 > 52.);
    }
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
