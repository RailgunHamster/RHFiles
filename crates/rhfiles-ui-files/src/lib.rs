//! Bounded window over a local, device, archive, search, recycle or network listing.
//! The provider is stateless. Swapping its Cordis library cannot drop a selection.
use rhfiles_ui_kit::{virtual_list::Grid, *};
use std::collections::BTreeMap;
plugin!("ui-files", layout);
mod columns;
mod recycle;

fn columns(b: Bounds) -> [Bounds; 5] {
    let space = (b.w - 38.).max(0.);
    let mut widths = if space > 650. {
        [space - 460., 140., 140., 100., 80.]
    } else if space > 550. {
        [space - 360., 140., 0., 119., 101.]
    } else if space > 370. {
        [space - 210., 130., 0., 0., 80.]
    } else if space > 210. {
        [space - 75., 0., 0., 0., 75.]
    } else {
        [space, 0., 0., 0., 0.]
    };
    let mut x = b.x + 10.;
    widths.each_mut().map(|w| {
        let r = rect(x, b.y, *w, b.h);
        x += *w;
        r
    })
}
fn header(s: &mut Scene, b: Bounds, r: &Request) {
    let p = r.pane();
    s.fill(b, "header");
    for (key, col) in ["name", "modified", "created", "type", "size"]
        .iter()
        .zip(columns(b))
    {
        if col.w < 20. {
            continue;
        }
        if *key != "name" {
            s.fill(col.inner(0., 0., 1., col.h), "divider");
        }
        let sorted = *key == p.sort;
        let mut text = r.model.label(key).to_owned();
        if sorted {
            text.push_str(if p.desc { " ▼" } else { " ▲" });
        }
        s.hit(col, format!("sort:{}:{key}", r.slot.pane), 0.);
        s.text(
            col.inner(6., 0., col.w - 12., col.h),
            &text,
            11.5,
            if sorted { "sub" } else { "muted" },
            if *key == "size" { 1 } else { -1 },
            sorted,
        );
    }
    s.fill(b.inner(0., b.h - 1., b.w, 1.), "divider");
}
fn file_icon(s: &mut Scene, b: Bounds, row: &Row) {
    let icon = if matches!(row.icon.as_str(), "drive" | "trash") {
        row.icon.as_str()
    } else if row.folder {
        "folder"
    } else if row.icon.is_empty() {
        "file"
    } else {
        &row.icon
    };
    if !row.thumb.is_empty() {
        s.image(b, &row.thumb, icon)
    } else {
        s.icon(
            b,
            icon,
            if row.color.is_empty() {
                "file"
            } else {
                &row.color
            },
        );
    }
}
// Keep the existing Row wire format for hot updates. Drive rows use badge for
// used percent, size/kind for free/total and detail for the localized summary.
fn drive_percent(row: &Row) -> Option<f32> {
    row.badge
        .parse::<f32>()
        .ok()
        .filter(|x| (0.0..=100.0).contains(x))
}
fn drive_meter(s: &mut Scene, bar: Bounds, pct: f32) {
    let r = bar.h / 2.;
    s.round(bar, r, "border", "");
    if pct > 0. {
        let fill = (bar.w * pct / 100.).max(1.);
        s.round(
            bar.inner(0., 0., fill, bar.h),
            r.min(fill / 2.),
            if pct >= 90. { "danger" } else { "accent" },
            "",
        );
    }
}
fn drive(s: &mut Scene, b: Bounds, row: &Row, main: &str, vertical: bool) {
    let narrow = b.w < 214.;
    let lead = if vertical {
        6.
    } else if narrow {
        36.
    } else {
        56.
    };
    let w = (b.w - lead - 8.).clamp(1., 380.);
    let icon = if vertical {
        b.inner(0., 4., b.w, (b.h - 76.).clamp(14., 48.))
            .square(34_f32.min((b.h - 76.).max(14.)))
    } else {
        b.inner(0., 0., lead, b.h)
            .square(if narrow { 23. } else { 35. })
    };
    s.icon(icon, "drive", "muted");
    let align = if vertical { 0 } else { -1 };
    let top = if vertical {
        b.h - 71.
    } else {
        (b.h - 57.) * 0.5
    };
    let pct = drive_percent(row);
    let title = b.inner(lead, top, w, 23.);
    s.text(
        title,
        &row.name,
        if narrow { 12.5 } else { 14. },
        main,
        align,
        false,
    );
    if let Some(pct) = pct {
        drive_meter(s, b.inner(lead, top + 26., w, 6.), pct);
    }
    let compact = format!("{} / {}", row.size, row.kind);
    let label = if pct.is_none() || advance(&row.detail, 12.) + 6. <= w {
        &row.detail
    } else {
        &compact
    };
    if vertical && pct.is_some() && advance(label, 11.) + 4. > w {
        s.center(b.inner(lead, top + 34., w, 16.), &row.size, 11., "muted");
        s.center(
            b.inner(lead, top + 50., w, 16.),
            &format!("/ {}", row.kind),
            11.,
            "muted",
        );
    } else {
        s.text(
            b.inner(lead, top + 34., w, 22.),
            label,
            if narrow { 11. } else { 12. },
            "muted",
            align,
            false,
        );
    }
}
fn detail(s: &mut Scene, b: Bounds, row: &Row, main: &str, result: bool) {
    if row.icon == "drive" && b.h >= 58. {
        return drive(s, b, row, main, false);
    }
    let c = columns(b);
    let leading = c[0];
    file_icon(s, leading.inner(6., 0., 16., b.h).square(16.), row);
    let badge = if row.badge.is_empty() || row.icon == "drive" {
        0.
    } else {
        24.
    };
    let width = leading.w - 38. - badge;
    let name_height = if result { b.h - 20. } else { b.h };
    s.text(
        leading.inner(31., 0., width, name_height),
        &row.name,
        12.5,
        main,
        -1,
        false,
    );
    if result {
        s.text(
            leading.inner(31., name_height - 2., width, 20.),
            &row.detail,
            11.,
            "muted",
            TAB_PATH,
            false,
        );
    }
    if badge > 0. {
        s.center(
            leading.inner(leading.w - badge, 0., badge, b.h),
            &row.badge,
            11.,
            "accent",
        )
    }
    for (j, value) in [&row.modified, &row.created, &row.kind, &row.size]
        .iter()
        .enumerate()
    {
        let col = c[j + 1];
        if col.w > 12. {
            s.text(
                col.inner(6., 0., col.w - 12., col.h),
                value,
                12.,
                "muted",
                if j == 3 { 1 } else { -1 },
                false,
            )
        }
    }
}
fn mobile_row(s: &mut Scene, b: Bounds, row: &Row, main: &str, pane: usize, scrollable: bool) {
    let narrow = b.w < 235.;
    let leading = if narrow { 43. } else { 68. };
    let inset = if scrollable && !narrow { 56. } else { 0. };
    if row.icon == "drive" {
        drive(s, b.inner(0., 0., b.w - 46. - inset, b.h), row, main, false);
    } else {
        file_icon(
            s,
            b.inner(if narrow { 0. } else { 2. }, 0., leading, b.h)
                .square(if narrow { 23. } else { 34. }),
            row,
        );
        let content = (b.w - leading - 46. - inset).max(1.);
        s.text(
            b.inner(leading, 9., content, 25.),
            &row.name,
            if narrow { 13. } else { 16. },
            main,
            -1,
            false,
        );
        let description = if row.detail.is_empty() {
            &row.kind
        } else {
            &row.detail
        };
        s.left(
            b.inner(leading, 34., content, 21.),
            description,
            12.,
            "muted",
        );
    }
    let menu = b.inner(b.w - 48. - inset, 2., 48., b.h - 4.);
    s.hit(menu, format!("rowmenu:{pane}:{}", row.index), 9.);
    s.icon(
        menu.square(22.),
        if row.selected { "checked" } else { "kebab" },
        if row.selected { "accent" } else { "muted" },
    );
    s.fill(
        b.inner(
            leading,
            b.h - 1.,
            b.w - leading - if scrollable { 60. } else { 16. },
            1.,
        ),
        "divider",
    );
}
fn tile(s: &mut Scene, b: Bounds, row: &Row, main: &str, card: bool, phone: bool, result: bool) {
    if row.icon == "drive" {
        drive(s, b, row, main, true);
        if row.selected {
            s.icon(b.inner(6., 6., 19., 19.), "checked", "accent");
        }
        return;
    }
    let label = if card { 50. } else { 32. };
    let frame = b.inner(7., 5., b.w - 14., b.h - label - 5.);
    let large = if row.thumb.is_empty() {
        frame.square(frame.h.min(frame.w) * 0.7)
    } else {
        frame
    };
    file_icon(s, large, row);
    s.text(
        b.inner(6., b.h - label, b.w - 12., if card { 24. } else { 30. }),
        &row.name,
        if phone { 13. } else { 12.5 },
        main,
        0,
        phone && row.folder,
    );
    if card {
        let meta = if row.detail.is_empty() {
            &row.size
        } else {
            &row.detail
        };
        let area = b.inner(6., b.h - 26., b.w - 12., 20.);
        if result {
            s.text(area, meta, 11., "muted", TAB_PATH, false);
        } else {
            s.center(area, meta, 11., "muted");
        }
    }
    if row.selected {
        s.icon(b.inner(6., 6., 19., 19.), "checked", "accent");
    }
}
pub fn layout(req: &Request) -> Scene {
    let mut s = Scene::new();
    let p = req.pane();
    let i = req.slot.pane;
    let phone = req.model.phone;
    let mut b = req.slot.rect;
    s.fill(b, "card");
    let drives = !phone && p.layout == "drives";
    let tiles = drives || matches!(p.layout.as_str(), "grid" | "cards" | "thumbnails");
    let result = !phone && req.model.labels.contains_key(&format!("results-{i}"));
    let card = p.layout == "cards";
    let miller = p.layout == "columns";
    if miller && !p.columns.is_empty() {
        header(&mut s, b.inner(0., 0., b.w, 32.), req);
        columns::paint(&mut s, b.inner(0., 32., b.w, b.h - 32.), req);
        return s;
    }
    let trash = p.layout == "recycle";
    if trash {
        b = recycle::heading(&mut s, b, req);
    } else if !phone && !miller && !drives {
        header(&mut s, b.inner(0., 0., b.w, 32.), req);
        b = b.inner(0., 32., b.w, b.h - 32.);
    }
    s.hit(b, format!("blank:{i}"), -1.);
    if p.count == 0 {
        s.center(b.pad(12.), &p.empty, 14., "dim");
        s.scroll(
            Scroll {
                id: format!("files:{i}"),
                rect: b,
                ..Default::default()
            },
            phone,
        );
        return s;
    }
    let padding = if tiles {
        if phone {
            8.
        } else {
            12.
        }
    } else {
        0.
    };
    let area = b.pad(padding);
    let cell = if drives {
        306.
    } else if tiles {
        if p.tile_size > 0. {
            p.tile_size.clamp(60., 450.)
        } else if phone {
            104.
        } else if card {
            187.
        } else {
            125.
        }
    } else {
        area.w
    };
    let height = if drives {
        82.
    } else if tiles {
        if card {
            158.
        } else if phone {
            132.
        } else {
            cell + 20.
        }
    } else if phone {
        64.
    } else if p.row_height > 0. {
        p.row_height.clamp(20., 128.)
    } else {
        30.
    };
    let gap = if tiles {
        if phone {
            7.
        } else {
            10.
        }
    } else {
        0.
    };
    // Section labels consume visual rows, never entry IDs. Gesture ranges,
    // keyboard selection, data paging and drag targets all use file indices.
    let groups = if !phone && p.layout == "details" {
        p.groups.as_slice()
    } else {
        &[]
    };
    let headers: Vec<_> = groups
        .iter()
        .enumerate()
        .map(|(i, g)| i + g.start)
        .collect();
    let visual = |idx: usize| idx.saturating_add(groups.partition_point(|g| g.start <= idx));
    let data = |v: usize| v.saturating_sub(headers.partition_point(|&h| h < v));
    let grid = Grid::new(area.w, cell, height, gap, p.count + groups.len());
    let max = grid.max_scroll(area.h);
    let offset = if let Some(focus) = p.reveal {
        if focus == 0 {
            0.
        } else {
            grid.reveal(visual(focus), req.offset, area.h)
        }
    } else {
        req.offset.clamp(0., max)
    };
    let visible = grid.visible(offset, area.h, 1);
    let overscan = grid.visible(offset, area.h, 8);
    let rows: BTreeMap<_, _> = req.items.iter().map(|v| (v.index, v)).collect();
    s.clip(b);
    for v in visible {
        let Some([x, y, w, h]) = grid.item(v) else {
            continue;
        };
        let row_bounds = area.inner(x, y - offset, w, h);
        if row_bounds.y >= b.bottom() || row_bounds.bottom() < b.y {
            continue;
        }
        if let Ok(n) = headers.binary_search(&v) {
            s.fill(row_bounds, "soft");
            s.text(
                row_bounds.inner(14., 0., w - 28., h),
                &groups[n].title,
                12.,
                "accent",
                -1,
                true,
            );
            continue;
        }
        let idx = data(v);
        let Some(row) = rows.get(&idx) else {
            // Never issue a stale action on a row whose page hasn't arrived.
            let loading = row_bounds.inner(12., (h - 8.) / 2., (w * 0.47).min(148.), 8.);
            s.round(loading, 4., "soft", "");
            continue;
        };
        if row.group {
            s.fill(row_bounds, "soft");
            s.text(
                row_bounds.inner(12., 0., w - 24., h),
                &row.name,
                12.,
                "muted",
                -1,
                true,
            );
            continue;
        }
        let selected = row.selected;
        let r = if tiles { 9. } else { 0. };
        if selected || tiles {
            s.round(
                row_bounds,
                r,
                if selected { "selected" } else { "card" },
                if selected && tiles {
                    "accent"
                } else if tiles {
                    "border"
                } else {
                    ""
                },
            );
        }
        if p.focus == Some(idx) && !selected {
            s.round(row_bounds.pad(0.5), r, "", "accent");
        }
        s.hit(row_bounds, format!("file:{i}:{idx}"), r);
        if selected && !tiles {
            s.fill(row_bounds.inner(0., 0., 3., h), "accent");
        }
        let main = if row.hidden || row.cut {
            "dim"
        } else if row.folder || phone {
            "text"
        } else {
            "sub"
        };
        if trash {
            recycle::row(&mut s, row_bounds, row, main, i)
        } else if drives {
            if row.icon == "drive" {
                drive(&mut s, row_bounds.pad(6.), row, main, false);
            } else {
                file_icon(&mut s, row_bounds.inner(6., 0., 56., h).square(33.), row);
                s.left(row_bounds.inner(62., 0., w - 72., h), &row.name, 14., main);
            }
        } else if tiles {
            tile(&mut s, row_bounds, row, main, card || result, phone, result);
            if phone {
                let menu = row_bounds.inner(w - 34., 0., 34., 36.);
                s.round(menu.square(25.), 12.5, "card", "divider");
                s.icon(
                    menu.square(15.),
                    if row.selected { "checked" } else { "kebab" },
                    "muted",
                );
                s.hit(menu, format!("rowmenu:{i}:{idx}"), 10.);
            }
        } else if phone {
            mobile_row(&mut s, row_bounds, row, main, i, max > 0.)
        } else if miller {
            file_icon(&mut s, row_bounds.inner(9., 0., 18., h).square(18.), row);
            s.left(row_bounds.inner(34., 0., w - 54., h), &row.name, 12.5, main);
            if row.folder {
                s.icon(
                    row_bounds.inner(w - 20., 0., 16., h).square(12.),
                    "forward",
                    "muted",
                );
            }
        } else {
            detail(&mut s, row_bounds, row, main, result)
        }
        if phone && p.swiped == Some(idx) && p.selected == 0 {
            let remove = row_bounds.inner(w - 70., 2., 68., h - 4.);
            s.round(remove, 10., "danger", "");
            s.hit(remove, format!("delete:{i}:{idx}"), 8.);
            s.icon(
                remove
                    .inner(0., remove.h / 2. - 24., remove.w, 25.)
                    .square(18.),
                "trash",
                "white",
            );
            s.center(
                remove.inner(0., remove.h / 2. + 1., remove.w, 20.),
                "删除",
                12.5,
                "white",
            );
        }
    }
    s.end_clip();
    let start = data(overscan.start);
    s.scroll(
        Scroll {
            id: format!("files:{i}"),
            rect: b,
            offset,
            max,
            columns: grid.columns,
            stride: grid.stride,
            start,
            end: data(overscan.end).min(start + MAX_WINDOW),
            ..Default::default()
        },
        phone,
    );
    s
}
#[cfg(test)]
mod tests {
    use super::*;
    fn request(layout: &str, count: usize) -> Request {
        Request {
            schema: SCHEMA,
            slot: Slot {
                kind: "files".into(),
                rect: rect(0., 0., 780., 520.),
                pane: 0,
            },
            model: Model {
                panes: vec![Pane {
                    layout: layout.into(),
                    count,
                    epoch: "1".into(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            ..Default::default()
        }
    }
    #[test]
    fn every_layout_is_bounded_and_reveals_last_item() {
        for mode in [
            "details",
            "thumbnails",
            "cards",
            "grid",
            "columns",
            "drives",
        ] {
            let mut r = request(mode, 100_000);
            r.model.panes[0].reveal = Some(99_999);
            r.items.push(Row {
                index: 99999,
                name: "a".into(),
                selected: true,
                ..Default::default()
            });
            let s = layout(&r);
            s.validate().unwrap();
            let a = &s.scrolls[0];
            assert_eq!(a.end, 100_000);
            assert!(a.start > 99_500);
            assert!(s
                .draw
                .iter()
                .any(|op| matches!(op,Paint::Hit(_,id,_) if id=="file:0:99999")));
            assert!(s.draw.len() < 500);
        }
    }
    #[test]
    fn drive_meter_preserves_folder_actions_on_desktop_and_phone() {
        for (mode, phone) in [
            ("drives", false),
            ("cards", false),
            ("details", true),
            ("grid", true),
        ] {
            for (pct, color) in [("94", "danger"), ("72", "accent"), ("", ""), ("0", "")] {
                let mut r = request(mode, 2);
                r.model.phone = phone;
                if phone {
                    r.slot.rect.w = 360.;
                }
                r.items.push(Row {
                    index: 0,
                    folder: true,
                    name: "System (C:)".into(),
                    icon: "drive".into(),
                    badge: pct.into(),
                    detail: "可用 12 GB / 共 200 GB".into(),
                    size: "12 GB".into(),
                    kind: "200 GB".into(),
                    ..Default::default()
                });
                r.items.push(Row {
                    index: 1,
                    folder: true,
                    name: "Docs".into(),
                    ..Default::default()
                });
                let scene = layout(&r);
                scene.validate().unwrap();
                assert!(scene
                    .draw
                    .iter()
                    .any(|p| matches!(p, Paint::Icon(_,icon,_) if icon=="drive")));
                assert!(scene
                    .draw
                    .iter()
                    .any(|p| matches!(p, Paint::Icon(_,icon,_) if icon=="folder")));
                assert!(scene
                    .draw
                    .iter()
                    .any(|p| matches!(p, Paint::Hit(_,id,_) if id=="file:0:0")));
                assert_eq!(
                    scene
                        .draw
                        .iter()
                        .any(|p| matches!(p, Paint::Hit(_,id,_) if id=="rowmenu:0:0")),
                    phone
                );
                let fill = scene.draw.iter().find_map(|p| match p {
                    Paint::Box(b, _, ink, _) if b.h == 6. && ink != "border" => Some(ink.as_str()),
                    _ => None,
                });
                assert_eq!(fill.unwrap_or(""), color);
            }
        }
    }
    #[test]
    fn desktop_folder_names_keep_regular_weight_and_folder_colour() {
        for mode in ["details", "thumbnails", "cards"] {
            let mut r = request(mode, 2);
            for (index, name) in ["工作流", "示例.txt"].iter().enumerate() {
                r.items.push(Row {
                    index,
                    name: name.to_string(),
                    folder: index == 0,
                    selected: index == 0,
                    ..Default::default()
                });
            }
            let scene = layout(&r);
            scene.validate().unwrap();
            for (name, colour) in [("工作流", "text"), ("示例.txt", "sub")] {
                assert!(
                    scene
                        .draw
                        .iter()
                        .any(|op| matches!(op, Paint::Text(_, size, ink, label, _, false)
                    if label == name && ink == colour && *size == 12.5)),
                    "{mode}: {name}"
                );
            }
        }
    }
    #[test]
    fn desktop_tiles_share_sort_targets_and_leave_the_header_outside_scrolling() {
        for mode in ["thumbnails", "cards"] {
            for count in [0, 600] {
                let mut r = request(mode, count);
                r.model.panes[0].sort = "modified".into();
                let scene = layout(&r);
                for field in ["name", "modified", "created", "type", "size"] {
                    let key = format!("sort:0:{field}");
                    assert!(scene.draw.iter().any(|op| matches!(op, Paint::Hit(b, id, _) if id == &key && b.bottom() <= scene.scrolls[0].rect.y)));
                }
                r.model.phone = true;
                let mobile = layout(&r);
                assert!(!mobile
                    .draw
                    .iter()
                    .any(|op| matches!(op, Paint::Hit(_, id, _) if id.starts_with("sort:"))));
            }
        }
    }

    #[test]
    fn no_stale_hit_or_single_page_scrollbar() {
        let r = request("details", 2);
        let s = layout(&r);
        assert!(s.scrolls[0].thumb.is_none());
        assert!(!s
            .draw
            .iter()
            .any(|op| matches!(op,Paint::Hit(_,id,_) if id.starts_with("file:"))));
    }
}
