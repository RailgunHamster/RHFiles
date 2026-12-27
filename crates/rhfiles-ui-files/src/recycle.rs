//! The recycle bin is a normal tab with a dedicated action strip. Permissions
//! and confirmation stay with the same local or remote recycle controller.
use rhfiles_ui_kit::*;
fn columns(b: Bounds) -> [Bounds; 4] {
    let w = (b.w - 67.).max(0.);
    let mut x = b.x + 51.;
    let proportions = if w >= 600. {
        [0.30, 0.35, 0.23, 0.12]
    } else if w >= 390. {
        [0.51, 0., 0.3, 0.19]
    } else {
        [0.76, 0., 0., 0.24]
    };
    proportions.map(|portion| {
        let c = rect(x, b.y, w * portion, b.h);
        x += c.w;
        c
    })
}
pub(crate) fn heading(s: &mut Scene, b: Bounds, r: &Request) -> Bounds {
    let p = r.pane();
    let mut x = 10.;
    let mut y = 14.;
    let notice = p.commands.iter().find(|c| c.id.ends_with(":notice"));
    for c in p
        .commands
        .iter()
        .filter(|c| !c.id.ends_with(":all") && !c.id.ends_with(":notice"))
    {
        let width = if c.id.ends_with(":search") {
            210.
        } else {
            advance(&c.title, 12.) + if c.icon.is_empty() { 20. } else { 41. }
        };
        let w = width.min((b.w - 20.).max(1.));
        if x + w > b.w - 5. && x > 10. {
            x = 10.;
            y += 35.;
        }
        let btn = b.inner(x, y, w, 30.);
        s.round(
            btn,
            6.,
            if c.selected { "selected" } else { "soft" },
            "divider",
        );
        s.button(btn, c, true);
        x += w + 6.;
    }
    // The summary belongs to this pane. Reserve its height before building
    // the virtual list so the first visible row and its hit target stay aligned.
    if let Some(c) = notice {
        let band = b.inner(10., y + 37., (b.w - 20.).max(1.), 32.);
        let color = if c.color == "danger" {
            "danger"
        } else {
            "accent"
        };
        s.round(band, 6., "soft", "divider");
        let end = (advance(&c.sub, 12.) + 26.).min(band.w * 0.36);
        s.left(
            band.inner(10., 0., (band.w - end - 13.).max(0.), band.h),
            &c.title,
            12.,
            color,
        );
        s.center(
            band.inner(band.w - end, 0., end, band.h),
            &c.sub,
            12.,
            "accent",
        );
        s.hit(band, &c.id, 6.);
        y += 37.;
    }
    let bar = b.inner(0., y + 49., b.w, 35.);
    s.fill(bar, "header");
    if let Some(all) = p.commands.iter().find(|c| c.id.ends_with(":all")) {
        let button = bar.inner(12., 0., 32., bar.h);
        checkbox(s, button.square(15.), all.selected);
        if !all.disabled {
            s.hit(button, &all.id, 5.);
        }
    }
    for (col, key) in columns(bar)
        .into_iter()
        .zip(["name", "originalFolder", "deletedAt", "size"])
    {
        if col.w < 16. {
            continue;
        }
        let sorted = p.sort == key;
        let mut label = r.model.label(&format!("trash-{key}")).to_owned();
        if sorted {
            label.push_str(if p.desc { " ▼" } else { " ▲" });
        }
        s.text(
            col.pad(5.),
            &label,
            11.5,
            if sorted { "accent" } else { "muted" },
            if key == "size" { 1 } else { -1 },
            sorted,
        );
        s.hit(col, format!("sort:{}:{key}", r.slot.pane), 0.);
    }
    s.fill(bar.inner(0., bar.h - 1., bar.w, 1.), "divider");
    b.inner(0., bar.bottom() - b.y, b.w, b.bottom() - bar.bottom())
}
fn checkbox(s: &mut Scene, b: Bounds, selected: bool) {
    s.round(
        b,
        2.,
        if selected { "accent" } else { "input" },
        if selected { "accent" } else { "muted" },
    );
    if selected {
        s.icon(b, "check", "white");
    }
}
pub(crate) fn row(s: &mut Scene, b: Bounds, row: &Row, main: &str, pane: usize) {
    let button = b.inner(12., 0., 32., b.h);
    checkbox(s, button.square(15.), row.selected);
    s.hit(button, format!("trash-check:{pane}:{}", row.index), 4.);
    s.fill(b.inner(0., b.h - 1., b.w, 1.), "divider");
    let cells = columns(b);
    super::file_icon(s, cells[0].inner(6., 0., 18., b.h).square(18.), row);
    s.left(
        cells[0].inner(31., 0., cells[0].w - 36., b.h),
        &row.name,
        12.5,
        main,
    );
    for (j, value) in [&row.detail, &row.modified, &row.size]
        .into_iter()
        .enumerate()
    {
        if cells[j + 1].w > 10. {
            s.text(
                cells[j + 1].pad(5.),
                value,
                12.,
                "muted",
                if j == 2 { 1 } else { -1 },
                false,
            );
        }
    }
}
