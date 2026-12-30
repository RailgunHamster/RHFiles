//! Cordis home cards, navigation drawers, context commands and inspector.
use rhfiles_ui_kit::*;
mod preferences;
plugin!("ui-panels", layout);
pub fn layout(r: &Request) -> Scene {
    let mut s = Scene::new();
    let b = r.slot.rect;
    match r.slot.kind.as_str() {
        "presentation" => {
            if let Some(layer) = &r.model.presentation {
                s.draw.clone_from(&layer.draw);
            }
        }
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
fn meter(s: &mut Scene, b: Bounds, c: &Command, gradient: bool) {
    if let Some(p) = c.progress {
        s.round(b, 3., if gradient { "#cbd2e0" } else { "divider" }, "");
        let width = b.w * p.clamp(0., 1.);
        if gradient && width >= 10. && p <= 0.9 {
            let step = (width - b.h) / 32.;
            s.round(b.inner(0., 0., b.h, b.h), 3., "accent", "");
            s.round(b.inner(width - b.h, 0., b.h, b.h), 3., "#238b81", "");
            for i in 0..32 {
                let color = format!(
                    "#{:02x}{:02x}{:02x}",
                    77 - 42 * i / 31,
                    107 + 32 * i / 31,
                    221 - 92 * i / 31
                );
                s.fill(
                    b.inner(b.h / 2. + i as f32 * step, 0., step + 0.3, b.h),
                    &color,
                );
            }
            return;
        }
        s.round(
            b.inner(0., 0., b.w * p.clamp(0., 1.), b.h),
            3.,
            if p > 0.9 { "danger" } else { "accent" },
            "",
        );
    }
}
fn index_card(s: &mut Scene, a: Bounds, c: &Command) {
    let compact = a.w < 300.;
    let x = if compact { 10. } else { 67. };
    if !compact {
        let icon = a.inner(17., 0., 38., a.h).square(38.);
        s.round(icon, 12., "selected", "");
        s.icon(icon.square(22.), "search", "accent");
    }
    let update = a.inner(
        a.w - if compact { 56. } else { 65. },
        (a.h - 55.) * 0.5,
        48.,
        55.,
    );
    let w = (update.x - a.x - x - 10.).max(1.);
    s.text(
        a.inner(x, 13., w, 21.),
        &c.title,
        if compact { 12. } else { 14. },
        "text",
        -1,
        true,
    );
    let mut line = String::new();
    let mut y = 41.;
    for ch in c.sub.chars() {
        if advance(&line, 11.) + 18. > w && y + 32. <= a.h {
            s.left(a.inner(x, y, w, 16.), &line, 11., "muted");
            line.clear();
            y += 16.;
        }
        line.push(ch);
    }
    s.left(a.inner(x, y, w, 16.), &line, 11., "muted");
    s.round(update, 11., "soft", "border");
    if !c.disabled {
        s.hit(update, &c.id, 11.);
    }
    let ink = if c.disabled { "dim" } else { "accent" };
    s.icon(update.inner(0., 9., 48., 19.).square(19.), &c.icon, ink);
    s.center(update.inner(0., 30., 48., 14.), "更新", 10., ink);
}
// A utility tile can occupy two lines of caption. The tallest item sets
// the height for the entire grid row, including its tap targets.
fn caption_lines(text: &str, width: f32) -> (&str, &str) {
    if advance(text, 10.) <= width {
        return (text, "");
    }
    let mut x = 0.;
    let mut boundary = 0;
    for (i, c) in text.char_indices() {
        if c.is_whitespace() && i > 0 {
            boundary = i;
        }
        x += advance(&text[i..i + c.len_utf8()], 10.);
        if x > width && i > 0 {
            let split = if boundary > 0 && advance(&text[boundary..], 10.) <= width {
                boundary
            } else {
                i
            };
            return (text[..split].trim_end(), text[split..].trim_start());
        }
    }
    (text, "")
}
// Keep capacity out of the label's ellipsis area, including in split panes.
fn drive_stats(c: &Command) -> Option<[&str; 6]> {
    c.progress?;
    c.aux.lines().collect::<Vec<_>>().try_into().ok()
}
fn drive_stacked(width: f32, stats: &[&str; 6]) -> bool {
    stats
        .chunks_exact(2)
        .any(|pair| advance(pair[1], 12.) + 6. > (width - 20.) / 3.)
}
fn drive_card(s: &mut Scene, a: Bounds, c: &Command, stats: [&str; 6]) {
    let pad = if a.w < 175. { 8. } else { 12. };
    let w = a.w - pad * 2.;
    let icon = if w < 145. { 0. } else { 38. };
    if icon > 0. {
        let badge = a.inner(pad, 10., 30., 30.);
        s.round(badge, 8., "soft", "border");
        s.icon(badge.square(19.), &c.icon, "accent");
    }
    let percent = format!(
        "{}%",
        (c.progress.unwrap_or_default() * 100.).round() as u32
    );
    s.left(
        a.inner(pad + icon, 6., w - icon - 38., 20.),
        &c.title,
        13.,
        "text",
    );
    s.text(
        a.inner(pad + w - 38., 6., 38., 20.),
        &percent,
        11.,
        "sub",
        1,
        false,
    );
    s.left(
        a.inner(pad + icon, 25., w - icon, 17.),
        &c.sub,
        11.5,
        "muted",
    );
    meter(s, a.inner(pad, 48., w, 4.), c, false);
    let stacked = drive_stacked(a.w, &stats);
    for (i, pair) in stats.chunks_exact(2).enumerate() {
        if stacked {
            let row = a.inner(pad, 58. + 19. * i as f32, w, 19.);
            let label = (advance(pair[0], 11.) + 4.).min(w * 0.4);
            s.left(row.inner(0., 0., label, row.h), pair[0], 11., "muted");
            s.text(
                row.inner(label, 0., w - label, row.h),
                pair[1],
                12.,
                "text",
                1,
                false,
            );
        } else {
            let col = (a.w - 20.) / 3.;
            let x = 10. + i as f32 * col;
            s.center(a.inner(x, 59., col, 16.), pair[0], 11., "muted");
            s.center(a.inner(x, 76., col, 19.), pair[1], 12., "text");
        }
    }
}
fn home(s: &mut Scene, b: Bounds, r: &Request) {
    let phone = r.model.phone;
    let p = r.pane();
    let gap = if phone && b.w <= 320. {
        6.
    } else if phone {
        8.
    } else {
        12.
    };
    let margin = if !phone {
        if b.w < 240. {
            8.
        } else {
            22.
        }
    } else if b.w >= 600. {
        16_f32.max((b.w - 840.) / 2.)
    } else if b.w <= 320. {
        8.
    } else {
        12.
    };
    let width = (b.w - margin * 2.).max(1.);
    let columns = if phone {
        if b.w <= 320. {
            2
        } else if b.w >= 600. {
            4
        } else {
            3
        }
    } else {
        ((width + gap) / 225.).floor().clamp(1., 6.) as usize
    };
    let cw = ((width + gap) / columns as f32 - gap).max(1.);
    let mut col = 0usize;
    let mut y = if phone { 8. } else { margin };
    let mut line: f32 = 0.;
    let mut layout = Vec::new();
    let mut heights = Vec::new();
    for c in &p.cards {
        let hero = matches!(c.aux.as_str(), "hero" | "index");
        let span = if hero || c.group {
            columns
        } else if c.aux == "wide" {
            columns.min(2)
        } else {
            1
        };
        let caption = if phone && c.aux.is_empty() && !c.group {
            caption_lines(&c.sub, (cw - 12.).max(1.))
        } else {
            ("", "")
        };
        let stats = if phone { None } else { drive_stats(c) };
        let h = if c.group {
            29.
        } else if let Some(values) = stats {
            if drive_stacked(cw, &values) {
                123.
            } else {
                104.
            }
        } else if !phone {
            72.
        } else if c.aux == "index" {
            if width < 250. {
                110.
            } else {
                91.
            }
        } else if hero {
            86.
        } else if c.aux == "category" {
            64.
        } else if !caption.1.is_empty() {
            110.
        } else {
            97.
        };
        if col + span > columns {
            heights.push(line);
            y += line + gap;
            col = 0;
            line = 0.;
        }
        if phone && c.aux == "index" {
            y += 8.;
        }
        layout.push((c, col, span, y, heights.len(), caption, stats));
        col += span;
        line = line.max(h);
    }
    heights.push(line);
    let max = (y + line + margin - b.h).max(0.);
    let offset = r.offset.clamp(0., max);
    s.clip(b);
    for (c, col, span, top, row, caption, stats) in layout {
        let h = heights[row];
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
            s.text(a, &c.title, 14., "sub", -1, phone);
            continue;
        }
        let hero = matches!(c.aux.as_str(), "hero" | "wide");
        let color = if c.color.is_empty() {
            "accent"
        } else {
            &c.color
        };
        let utility = phone && c.aux.is_empty() && !c.selected;
        s.round(
            a,
            if phone {
                if hero || c.aux == "index" {
                    16.
                } else {
                    13.
                }
            } else {
                9.
            },
            if hero {
                if phone && !r.model.dark {
                    "#f4f7ff"
                } else {
                    "selected"
                }
            } else if utility {
                "soft"
            } else {
                "card"
            },
            if hero {
                if phone && !r.model.dark {
                    "#b5c3f4"
                } else {
                    "accentSoft"
                }
            } else if phone && c.selected && !r.model.dark {
                "#a3cfd2"
            } else {
                "border"
            },
        );
        if phone && c.aux == "index" {
            index_card(s, a, c);
            continue;
        }
        if !c.disabled {
            s.hit(a, &c.id, 10.);
        }
        if let Some(values) = stats {
            drive_card(s, a, c, values);
            continue;
        }
        if !phone || hero || c.aux == "index" {
            let ismall = a.w < 180.;
            let width = if ismall {
                43.
            } else if phone {
                70.
            } else {
                65.
            };
            let icon = a
                .inner(
                    if ismall { 5. } else { 15. },
                    4.,
                    if ismall { 29. } else { 42. },
                    a.h - 21.,
                )
                .square(if ismall { 29. } else { 42. });
            s.round(icon, 10., if hero { "card" } else { "soft" }, "border");
            s.icon(icon.square(if ismall { 18. } else { 28. }), &c.icon, color);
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
                phone,
            );
            s.left(
                area.inner(0., h * 0.43, area.w, h * 0.26),
                &c.sub,
                11.,
                "muted",
            );
            meter(
                s,
                a.inner(15., h - 19., a.w - 30., 5.),
                c,
                phone && !r.model.dark,
            );
        } else if c.aux == "category" && a.w >= 96. {
            let icon = a.inner(10., (h - 36.) / 2., 36., 36.);
            s.round(icon, 10., "soft", "border");
            s.icon(icon.square(20.), &c.icon, color);
            s.text(
                a.inner(54., 0., a.w - 58., a.h),
                &c.title,
                12.5,
                "text",
                -1,
                true,
            );
        } else {
            let icon = a.inner(0., 11., a.w, 36.).square(36.);
            s.round(icon, 10., "card", "border");
            s.icon(icon.square(20.), &c.icon, color);
            s.text(
                a.inner(4., 51., a.w - 8., 21.),
                &c.title,
                12.5,
                "text",
                0,
                true,
            );
            if h >= 80. {
                s.center(a.inner(5., 71., a.w - 10., 19.), caption.0, 10., "muted");
                if !caption.1.is_empty() {
                    s.center(a.inner(5., 85., a.w - 10., 19.), caption.1, 10., "muted");
                }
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
    let n = p
        .items
        .iter()
        .take_while(|c| !matches!(c.aux.as_str(), "meta" | "quick"))
        .count();
    let (content, details) = p.items.split_at(n);
    let metadata = details.iter().take_while(|c| c.aux == "meta").count();
    let mut x = 0.;
    let mut y = 0.;
    let mut actions = Vec::new();
    for c in &details[metadata..] {
        let w = (advance(&c.title, 11.) + if c.icon.is_empty() { 20. } else { 40. })
            .min((b.w - 72.).max(1.));
        if x > 0. && x + w > b.w - 72. {
            x = 0.;
            y += 32.;
        }
        actions.push((c, x, y, w));
        x += w + 6.;
    }
    let h = metadata as f32 * 20. + if actions.is_empty() { 0. } else { y + 47. } + 28.;
    // In very short windows keep all commands reachable in one scroll area.
    if !details.is_empty() && b.h < 160. + h {
        options(
            s,
            b.inner(8., 80., b.w - 16., b.h - 88.),
            "preview",
            &p.items,
            r.offset,
            false,
        );
        return;
    }
    if !details.is_empty() {
        let card = b.inner(14., b.h - h - 10., b.w - 28., h);
        s.round(card, 10., "card", "border");
        for (j, c) in details[..metadata].iter().enumerate() {
            let row = card.inner(15., 10. + 20. * j as f32, card.w - 30., 20.);
            s.left(row, &c.title, 11., "dim");
            s.text(
                row.inner(50., 0., row.w - 50., row.h),
                &c.sub,
                11.,
                "sub",
                1,
                false,
            );
        }
        if !actions.is_empty() {
            let start = metadata as f32 * 20. + 19.;
            s.fill(card.inner(15., start, card.w - 30., 1.), "divider");
            for (c, x, y, w) in actions {
                let btn = card.inner(15. + x, start + 10. + y, w, 27.);
                s.round(btn, 6., "soft", "border");
                if !c.disabled {
                    s.hit(btn, &c.id, 6.);
                }
                let left = if c.icon.is_empty() { 0. } else { 16. };
                if left > 0. {
                    s.icon(btn.inner(8., 0., 14., btn.h).square(14.), &c.icon, "muted");
                }
                s.center(
                    btn.inner(left, 0., w - left, btn.h),
                    &c.title,
                    11.,
                    if c.disabled { "dim" } else { "text" },
                );
            }
        }
    }
    let area = b.inner(
        12.,
        88.,
        b.w - 24.,
        b.h - 98. - if details.is_empty() { 0. } else { h + 10. },
    );
    if !p.image.is_empty() {
        s.image(area.pad(7.), &p.image, "image");
        s.hit(area, "preview:open", 8.);
    } else if content.is_empty() {
        s.center(b.inner(8., 125., b.w - 16., 36.), &p.subtitle, 12., "dim");
    } else {
        options(s, area, "preview", content, r.offset, false);
    }
}
fn drawer(s: &mut Scene, b: Bounds, r: &Request) {
    let i = r.slot.pane;
    let p = r.pane();
    let permanent =
        r.model.labels.contains_key(&format!("rail-{i}")) && b.w <= r.model.sidebar_width;
    let width = if permanent {
        b.w
    } else {
        (b.w * 0.84).min(320.)
    };
    let a = if permanent {
        b
    } else {
        rect(b.x - width * (1. - r.drawer.clamp(0., 1.)), b.y, width, b.h)
    };
    s.clip(b);
    if !permanent {
        s.fill(b, "veil");
        s.hit(b, format!("drawer-close:{i}"), -1.);
    }
    s.fill(a, "card");
    s.hit(a, "shield", -1.);
    s.text(
        a.inner(58., 4., a.w - if permanent { 120. } else { 172. }, 76.),
        "RHFiles",
        20.,
        "text",
        -1,
        true,
    );
    let icon = r
        .model
        .labels
        .get(&format!("brand-{i}"))
        .map_or("folder", String::as_str);
    s.icon(a.inner(20., 28., 24., 24.), icon, "gold");
    if !permanent {
        let close = a.inner(a.w - 68., 18., 48., 48.);
        s.hit(close, format!("drawer-close:{i}"), 10.);
        s.icon(close.square(23.), "close", "muted");
    }
    let more = a.inner(a.w - if permanent { 68. } else { 130. }, 18., 48., 48.);
    s.hit(more, format!("phone:{i}:drawer-more"), 10.);
    s.icon(more.square(21.), "kebab", "muted");
    options(
        s,
        a.inner(8., 84., a.w - 16., a.h - 90.),
        &format!("drawer:{i}"),
        &p.drawer,
        r.offset,
        true,
    );
    s.end_clip();
}
fn settings_page(s: &mut Scene, b: Bounds, r: &Request, tool: &Panel, tabs: usize) {
    let inset = if b.w <= 320. { 8. } else { 12. };
    let area = b.pad(inset);
    let wide = b.w >= 720.;
    let nav = if wide {
        area.inner(0., 0., 180., area.h.min(12. + tabs as f32 * 48.))
    } else {
        area.inner(0., 0., area.w, 56.)
    };
    s.round(nav, 14., "card", "border");
    s.clip(nav.pad(4.));
    let mut x = if wide { 6. } else { 6. - tool.x };
    for (j, c) in tool.items[..tabs].iter().enumerate() {
        let w = if wide {
            nav.w - 12.
        } else {
            advance(&c.title, 13.) + 28.
        };
        let btn = nav.inner(x, if wide { 6. + j as f32 * 48. } else { 6. }, w, 44.);
        if c.selected {
            s.round(btn, 9., "selected", "");
        }
        s.text(
            btn.pad(3.),
            &c.title,
            13.,
            if c.selected { "accent" } else { "text" },
            0,
            c.selected,
        );
        s.hit(btn, &c.id, 9.);
        if !wide {
            x += w + 4.;
        }
    }
    s.end_clip();
    let body = if wide {
        area.inner(204., 0., area.w - 204., area.h)
    } else {
        area.inner(0., 68., area.w, area.h - 68.)
    };
    let pad = if b.w <= 320. { 15. } else { 19. };
    let w = (body.w - 2. * pad).max(1.);
    let mut rows = Vec::new();
    let mut y = pad;
    let mut mode = 0;
    for c in &tool.items[tabs..] {
        let note = c.disabled && !c.group && c.icon.is_empty();
        let lines = if note {
            preferences::lines(&c.title, w, 13.)
        } else {
            Vec::new()
        };
        let h = if note {
            lines.len() as f32 * 23. + 25.
        } else if c.group {
            37.
        } else if !c.sub.is_empty() {
            60.
        } else {
            52.
        };
        if c.icon == "gallery-mode" {
            mode += 1;
        }
        rows.push((c, y, h, lines, mode));
        if mode != 1 || c.icon != "gallery-mode" {
            y += h;
        }
    }
    let total = y + pad;
    let max = (total - body.h).max(0.);
    let offset = r.offset.clamp(0., max);
    s.clip(body);
    s.round(
        body.inner(0., -offset, body.w, total),
        16.,
        "card",
        "border",
    );
    for (c, y, h, lines, mode) in rows {
        let row = body.inner(pad, y - offset, w, h);
        if row.y >= body.bottom() || row.bottom() <= body.y {
            continue;
        }
        if !lines.is_empty() {
            for (j, line) in lines.iter().enumerate() {
                s.left(
                    row.inner(0., 11. + j as f32 * 23., w, 23.),
                    line,
                    13.,
                    "muted",
                );
            }
        } else if c.group {
            s.text(row.inner(0., 0., w, 24.), &c.title, 17., "text", -1, true);
        } else if c.icon == "gallery-mode" {
            let label = if w >= 220. { 71. } else { 0. };
            let width = ((w - label) * 0.5).min(77.);
            if mode == 1 {
                if label > 0. {
                    s.left(row.inner(0., 0., label, h), &tool.subtitle, 15., "text");
                }
                s.round(row.inner(label, 0., width * 2., h), 10., "card", "border");
            }
            let btn = row
                .inner(label + width * (mode - 1) as f32, 0., width, h)
                .pad(4.);
            if c.selected {
                s.round(btn, 9., "selected", "");
            }
            s.center(
                btn,
                &c.title,
                12.,
                if c.selected { "accent" } else { "muted" },
            );
            if !c.disabled {
                s.hit(btn, &c.id, 8.);
            }
        } else {
            let btn = row.inner(0., 0., w, h - 8.);
            s.round(btn, 10., "soft", "border");
            s.left(
                btn.inner(13., 0., w - 26., if c.sub.is_empty() { btn.h } else { 26. }),
                &c.title,
                15.,
                "text",
            );
            if !c.sub.is_empty() {
                s.left(btn.inner(13., 25., w - 26., 22.), &c.sub, 12., "muted");
            }
            if !c.disabled {
                s.hit(btn, &c.id, 10.);
            }
        }
    }
    s.end_clip();
    s.scroll(
        Scroll {
            id: format!("tool:{}", r.slot.pane),
            rect: body,
            max,
            offset,
            ..Default::default()
        },
        true,
    );
}
fn tool_page(s: &mut Scene, b: Bounds, r: &Request, tool: &Panel) {
    let tabs = tool
        .items
        .iter()
        .take_while(|c| c.group && c.icon == "section")
        .count();
    if tabs > 0 {
        return settings_page(s, b, r, tool, tabs);
    }
    let body = b.pad(10.);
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
    let drawer = id.starts_with("drawer:");
    let height = |c: &Command| {
        if drawer {
            return if c.disabled {
                32.
            } else if c.group {
                43.
            } else {
                52.
            };
        }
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
        } else if phone && id == "overlay" {
            54.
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
        let sheet = phone && id == "overlay";
        let mut dx = if sheet {
            20.
        } else if phone {
            15.
        } else {
            10.
        };
        if !c.icon.is_empty() {
            s.icon(
                a.inner(dx, 0., if sheet || drawer { 24. } else { 20. }, h)
                    .square(if sheet || drawer {
                        24.
                    } else if phone {
                        20.
                    } else {
                        15.
                    }),
                &c.icon,
                color,
            );
            dx += if sheet || drawer {
                42.
            } else if phone {
                34.
            } else {
                26.
            };
        }
        let width = a.w - dx - if c.aux.is_empty() { 8. } else { 38. };
        let sz = if drawer && !c.group && !c.disabled {
            16.
        } else if c.group {
            11.
        } else if sheet {
            15.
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
    let mut region = Scroll {
        id: id.into(),
        rect: b,
        max,
        offset,
        ..Default::default()
    };
    if !drawer {
        s.scroll(region, phone);
        return;
    }
    if max > 0. && b.h > 0. {
        // A drawer often overflows by just one row. Avoid painting a nearly
        // full-height divider. Keep the wide finger target independent of ink.
        let h = (b.h * b.h / (max + b.h)).clamp(42., 96.).min(b.h * 0.9);
        let y = b.y + (b.h - h) * (offset / max);
        region.thumb = Some(rect(b.right() - 9., y, 9., h));
        s.round(rect(b.right() - 2.5, y, 2.5, h), 1.25, "scroll", "");
    }
    s.scrolls.push(region);
}
fn overlay(s: &mut Scene, b: Bounds, r: &Request, p: &Panel) {
    if p.kind == "settings" {
        return preferences::draw(s, b, r, p);
    }
    let phone = r.model.phone;
    let dialog = p.kind != "menu";
    let w = if phone {
        b.w.min(560.)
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
    let head = if phone {
        if p.title.is_empty() {
            14.
        } else {
            66.
        }
    } else if p.title.is_empty() {
        0.
    } else {
        46.
    };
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
                    54.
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
    s.round(a, if phone { 20. } else { 12. }, "card", "border");
    s.hit(a, "shield", -1.);
    if phone {
        s.round(a.inner(a.w * 0.5 - 16., 9., 32., 4.), 2., "divider", "");
        s.text(
            a.inner(20., 17., a.w - 40., (head - 17_f32).max(0.)),
            &p.title,
            18.,
            "text",
            -1,
            true,
        );
        options(
            s,
            a.inner(0., head, w, h - 12. - head),
            "overlay",
            &p.items,
            r.offset,
            true,
        );
        return;
    }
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
    fn desktop_home_keeps_all_drive_values_separate_from_long_labels() {
        for width in [150., 240., 320., 520., 1000., 1600.] {
            for labels in [["已用", "可用", "总计"], ["Used", "Free", "Total"]] {
                let mut request = Request::default();
                request.slot.rect = rect(0., 0., width, 800.);
                request.slot.kind = "home".into();
                let mut group = Command::new("", "Drives", "");
                group.group = true;
                let mut drive = Command::new("drive", "D:", "drive");
                drive.progress = Some(0.98);
                drive.sub = "Long remote device and folder name ".repeat(5);
                let items = [
                    labels[0], "12.5 TB", labels[1], "265.3 GB", labels[2], "12.7 TB",
                ];
                drive.aux = items.join("\n");
                request.model.panes = vec![Pane {
                    home: true,
                    cards: vec![group, drive, Command::new("desktop", "Desktop", "desktop")],
                    ..Default::default()
                }];
                let scene = layout(&request);
                scene.validate().unwrap();
                let mut boxes: Vec<Bounds> = Vec::new();
                for op in &scene.draw {
                    if let Paint::Text(b, size, _, value, _, bold) = op {
                        assert!(!bold, "bold desktop home caption {value}");
                        if items.contains(&value.as_str()) {
                            assert!(
                                b.x >= 0. && b.right() <= width && b.w >= advance(value, *size)
                            );
                            for other in &boxes {
                                let overlap = b.intersect(*other);
                                assert!(overlap.w * overlap.h < 0.01);
                            }
                            boxes.push(*b);
                        }
                    }
                }
                assert_eq!(boxes.len(), 6);
            }
        }
    }

    #[test]
    fn drawer_indicator_is_small_but_preserves_the_drag_target() {
        let area = rect(8., 84., 304., 620.);
        for count in [4, 12, 50, 500] {
            let items = vec![Command::new("file", "directory", "folder"); count];
            for offset in [0., 1e6] {
                let mut s = Scene::new();
                options(&mut s, area, "drawer:0", &items, offset, true);
                s.validate().unwrap();
                let region = &s.scrolls[0];
                let ink = s.draw.iter().find_map(|p| match p {
                    Paint::Box(b, _, key, _) if key == "scroll" => Some(*b),
                    _ => None,
                });
                if count == 4 {
                    assert!(ink.is_none() && region.thumb.is_none());
                    continue;
                }
                let (thumb, ink) = (region.thumb.unwrap(), ink.unwrap());
                assert_eq!(thumb.x, area.right() - 9.);
                assert!(thumb.has(ink.cx(), ink.cy()) && ink.w <= 3.);
                assert_eq!(thumb.h, ink.h);
                assert!((42.0..=96.0).contains(&ink.h));
                if offset == 0. {
                    assert_eq!(ink.y, area.y);
                } else {
                    assert_eq!(ink.bottom(), area.bottom());
                }
            }
        }
    }
    #[test]
    fn utility_caption_wraps_at_a_word_boundary() {
        assert_eq!(
            caption_lines("Windows / Android 同网互传", 112.),
            ("Windows / Android", "同网互传")
        );
        assert_eq!(
            caption_lines("SMB / FTP / WebDAV", 112.),
            ("SMB / FTP / WebDAV", "")
        );
        assert_eq!(
            caption_lines("系统授权与文件提供者", 60.),
            ("系统授权与文", "件提供者")
        );
    }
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
