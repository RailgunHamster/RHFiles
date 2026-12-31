//! A sliding strip of independent, virtualized Miller columns.
use rhfiles_ui_kit::{virtual_list::Grid, *};

pub(super) fn paint(s: &mut Scene, area: Bounds, req: &Request) {
    let pane = req.pane();
    let i = req.slot.pane;
    let w = (area.w / pane.columns.len() as f32).min(220.);
    s.hit(area, format!("blank:{i}"), -1.);
    for (n, c) in pane.columns.iter().enumerate() {
        let cell = area.inner(n as f32 * w, 0., w, area.h);
        let head = cell.inner(0., 0., w, 31.);
        s.fill(head, "header");
        let prev = n == 0 && pane.earlier;
        let next = n + 1 == pane.columns.len() && pane.later;
        for (show, x, icon) in [(prev, 0., "back"), (next, w - 32., "forward")] {
            if show {
                let btn = head.inner(x, 0., 32., head.h);
                s.hit(btn, format!("column-nav:{i}:{icon}"), 5.);
                s.icon(btn.square(13.), icon, "accent");
            }
        }
        let x = if prev { 33. } else { 12. };
        s.text(
            head.inner(x, 0., w - x - if next { 36. } else { 9. }, head.h),
            &c.title,
            12.5,
            "sub",
            -1,
            true,
        );
        let b = cell.inner(0., head.h, w - 1., cell.h - head.h);
        s.fill(cell.inner(w - 1., 0., 1., cell.h), "divider");
        let g = Grid::new(b.w, b.w, 31., 0., c.count);
        let max = g.max_scroll(b.h);
        let offset = if let Some(idx) = c.reveal {
            g.reveal(idx, c.offset, b.h)
        } else {
            c.offset.clamp(0., max)
        };
        let overscan = g.visible(offset, b.h, 6);
        s.clip(b);
        if c.count == 0 {
            s.center(
                b.pad(8.),
                if c.error.is_empty() {
                    &pane.empty
                } else {
                    &c.error
                },
                12.,
                "muted",
            );
        }
        for row in &c.rows {
            let Some([_, y, _, h]) = g.item(row.index) else {
                continue;
            };
            let t = b.inner(0., y - offset, b.w, h);
            if t.bottom() <= b.y || t.y >= b.bottom() {
                continue;
            }
            if row.selected {
                s.round(t.pad(1.), 5., "selected", "");
            }
            s.hit(t, format!("column:{i}:{}:{}", c.id, row.index), 5.);
            if row.icon == "drive" {
                s.icon(t.inner(4., 0., 23., t.h).square(18.), "drive", "muted");
                let width = (t.w - 52.).max(1.);
                s.left(t.inner(31., 0., width, 14.), &row.name, 11.5, "text");
                if let Some(pct) = super::drive_percent(row) {
                    super::drive_meter(s, t.inner(31., 14., width, 3.), pct);
                    s.left(
                        t.inner(31., 17., width, 14.),
                        &format!("{} / {}", row.size, row.kind),
                        10.5,
                        "muted",
                    );
                }
            } else {
                super::file_icon(s, t.inner(8., 0., 18., t.h).square(17.), row);
                s.left(
                    t.inner(33., 0., t.w - 55., t.h),
                    &row.name,
                    12.5,
                    if row.selected { "accent" } else { "text" },
                );
            }
            if row.folder {
                s.icon(
                    t.inner(t.w - 20., 0., 14., t.h).square(11.),
                    "forward",
                    "muted",
                );
            }
        }
        s.end_clip();
        s.scroll(
            Scroll {
                id: format!("miller:{i}:{}", c.id),
                rect: b,
                offset,
                max,
                columns: 1,
                stride: 31.,
                start: overscan.start,
                end: overscan.end,
                ..Default::default()
            },
            false,
        );
    }
}
