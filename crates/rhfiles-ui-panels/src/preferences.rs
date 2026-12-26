//! One vocabulary for the desktop preferences dialog and mobile drill-down
//! settings. Commands are opaque references to controls in the current snapshot.
use rhfiles_ui_kit::*;

pub(super) fn lines(text: &str, width: f32, sz: f32) -> Vec<String> {
    let mut rows = vec![];
    let mut line = String::new();
    let mut x = 0.;
    for ch in text.chars().take(6000) {
        let w = if ch.is_ascii() { sz * 0.585 } else { sz };
        if (x + w > width || ch == '\n') && !line.is_empty() {
            rows.push(std::mem::take(&mut line));
            x = 0.;
        }
        if ch != '\n' && (!line.is_empty() || !ch.is_whitespace()) {
            line.push(ch);
            x += w;
        }
    }
    if !line.is_empty() {
        rows.push(line)
    }
    rows
}

pub(crate) fn draw(s: &mut Scene, b: Bounds, r: &Request, p: &Panel) {
    let phone = r.model.phone;
    let w = (b.w - if phone { 0. } else { 32. }).clamp(1., 1020.);
    let h = (b.h * if phone { 1. } else { 0.885 }).clamp(1., 820.);
    let a = if phone {
        b
    } else {
        rect(b.cx() - w / 2., b.cy() - h / 2., w, h)
    };
    let w = a.w;
    let h = a.h;
    let head = if phone { 54. } else { 66. };
    let nav_width = if phone {
        0.
    } else {
        (w * 0.23).clamp(135., 202.)
    };
    let footer = if p.items.iter().any(|c| c.aux == "footer") {
        62.
    } else {
        0.
    };
    s.hit(b, "dismiss", -1.);
    s.fill(b, "veil");
    s.round(a, if phone { 0. } else { 15. }, "card", "border");
    s.clip(a);
    s.hit(a, "shield", -1.);
    s.text(
        a.inner(
            21.,
            0.,
            w - 74.,
            if phone || p.subtitle.is_empty() {
                head
            } else {
                47.
            },
        ),
        &p.title,
        if phone { 17. } else { 14. },
        "text",
        -1,
        true,
    );
    if !phone && !p.subtitle.is_empty() {
        s.left(a.inner(21., 34., w - 74., 22.), &p.subtitle, 11.5, "muted");
    }
    let x = a.inner(w - 50., (head - 34.) / 2., 34., 34.);
    s.hit(x, "dismiss", 7.);
    s.icon(x.square(16.), "close", "muted");
    s.fill(a.inner(0., head - 1., w, 1.), "divider");
    let tabs: Vec<_> = p.items.iter().filter(|c| c.aux == "section").collect();
    let top = if phone && !tabs.is_empty() {
        head + 42.
    } else {
        head
    };
    if phone && !tabs.is_empty() {
        let index = tabs.iter().position(|c| c.selected).unwrap_or(0);
        let tab_w = (w / 3.).clamp(1., 155.);
        let n = ((w / tab_w).floor() as usize).max(1);
        let start = index
            .saturating_sub(n / 2)
            .min(tabs.len().saturating_sub(n));
        for (i, c) in tabs.into_iter().skip(start).take(n).enumerate() {
            let t = a.inner(i as f32 * w / n as f32, head, w / n as f32, 42.);
            s.hit(t, &c.id, 4.);
            s.center(
                t.pad(2.),
                &c.title,
                13.,
                if c.selected { "accent" } else { "muted" },
            );
            if c.selected {
                s.round(t.inner(12., 39., t.w - 24., 3.), 1.5, "accent", "");
            }
        }
    } else if !tabs.is_empty() {
        let nav = a.inner(0., head, nav_width, h - head - footer);
        s.fill(nav, "sidebar");
        s.fill(nav.inner(nav.w - 1., 0., 1., nav.h), "divider");
        let step = ((nav.h - 12.) / tabs.len() as f32).clamp(22., 39.);
        let total = (step * tabs.len() as f32 + 12. - nav.h).max(0.);
        let off = p.x.clamp(0., total);
        s.clip(nav);
        for (i, c) in tabs.iter().enumerate() {
            let t = nav.inner(8., 6. + i as f32 * step - off, nav.w - 16., step - 2.);
            s.button(t, c, true);
        }
        s.end_clip();
        s.scroll(
            Scroll {
                id: "overlay-nav".into(),
                rect: nav,
                offset: off,
                max: total,
                ..Default::default()
            },
            false,
        );
    }
    let viewport = a.inner(nav_width, top, w - nav_width, h - top - footer);
    if phone {
        s.fill(viewport, "background");
    }
    let pad = if phone {
        13.
    } else {
        (viewport.w * 0.059).clamp(12., 48.)
    };
    let avail = (viewport.w - pad * 2.).max(1.);
    let fs = if phone { 14. } else { 13. };
    let mut rows = vec![];
    let inset = if phone { 12. } else { 18. };
    let mut height = inset;
    for c in &p.items {
        let field = matches!(
            c.aux.as_str(),
            "select" | "number" | "edit" | "button" | "toggle"
        );
        let value_w = if !field {
            0.
        } else if c.aux == "toggle" {
            60.
        } else {
            (avail * 0.46).clamp(56., 347.)
        };
        let size = match c.aux.as_str() {
            "section" | "footer" => continue,
            "heading" => 18.,
            "help" => 12.,
            _ => fs,
        };
        let text = lines(&c.title, avail - value_w - 26., size);
        let intro = rows.len() < 2 && !phone;
        let rh = if !phone && c.aux == "help" {
            text.len() as f32 * 17. + if intro { 18. } else { 40. }
        } else {
            (text.len() as f32 * (size + 5.) + if c.aux == "help" { 11. } else { 19. }).max(
                if field && phone {
                    54.
                } else if field {
                    50.
                } else {
                    23.
                },
            )
        };
        rows.push((c, value_w, size, text, rh, intro));
        height += rh;
    }
    let max = (height + 16. - viewport.h).max(0.);
    let offset = r.offset.clamp(0., max);
    s.clip(viewport);
    let mut y = viewport.y + inset - offset;
    if !phone && height > 120. {
        s.round(
            rect(viewport.x + pad, y + 75., avail, height - 75.),
            14.,
            "card",
            "divider",
        );
    }
    for (c, vw, size, text, rh, intro) in rows {
        let row = rect(viewport.x + pad, y, avail, rh);
        y += rh;
        if row.bottom() <= viewport.y || row.y >= viewport.bottom() {
            continue;
        }
        let help = c.aux == "help";
        let heading = c.aux == "heading";
        let color = if c.disabled && !help {
            "dim"
        } else if help {
            "muted"
        } else if heading {
            "text"
        } else {
            "sub"
        };
        if help && !intro && !phone {
            s.round(row.pad(8.), 7., "soft", "");
        }
        if !heading && !help {
            if phone {
                s.round(row.pad(1.), 9., "card", "divider");
            } else {
                s.fill(row.inner(0., row.h - 1., row.w, 1.), "divider");
            }
            if !c.disabled {
                s.hit(row, &c.id, 7.);
            }
        }
        let y0 = row.cy() - text.len() as f32 * (size + 5.) * 0.5;
        for (i, line) in text.iter().enumerate() {
            s.text(
                rect(
                    row.x + if intro { 0. } else { 18. },
                    y0 + i as f32 * (size + 5.),
                    (row.w - vw - 15.).max(0.),
                    size + 5.,
                ),
                line,
                size,
                color,
                -1,
                heading,
            );
        }
        if !phone && c.aux == "toggle" {
            let t = rect(row.right() - 35., row.cy() - 8., 16., 16.);
            s.round(
                t,
                2.,
                if c.selected { "accent" } else { "input" },
                if c.selected { "accent" } else { "muted" },
            );
            if c.selected {
                s.icon(t.pad(1.), "check", "white");
            }
        } else if c.aux == "toggle" {
            let t = rect(row.right() - 51., row.cy() - 11., 39., 22.);
            s.round(
                t,
                11.,
                if c.disabled {
                    "dim"
                } else if c.selected {
                    "accent"
                } else {
                    "scroll"
                },
                "",
            );
            s.round(
                t.inner(if c.selected { 19. } else { 3. }, 3., 16., 16.),
                8.,
                "white",
                "",
            );
        } else if vw > 0. {
            let t = rect(row.right() - vw, row.cy() - 16., vw - 18., 32.);
            s.round(t, 7., "input", "border");
            let select = c.aux == "select";
            if select {
                s.icon(
                    t.inner(t.w - 24., 0., 20., t.h).square(13.),
                    "down",
                    "muted",
                );
            }
            s.left(
                t.inner(11., 0., t.w - if select { 36. } else { 19. }, t.h),
                &c.sub,
                fs,
                if c.disabled { "dim" } else { "sub" },
            );
        } else if !c.id.is_empty() {
            s.icon(
                row.inner(row.w - 28., 0., 24., row.h).square(13.),
                "forward",
                "muted",
            );
        }
    }
    s.end_clip();
    s.scroll(
        Scroll {
            id: "overlay".into(),
            rect: viewport,
            offset,
            max,
            ..Default::default()
        },
        phone,
    );
    if footer > 0. {
        s.fill(a.inner(0., h - footer, w, 1.), "divider");
        let mut x = w - 18.;
        for c in p.items.iter().rev().filter(|c| c.aux == "footer") {
            let bw = (advance(&c.title, 13.) + 32.).clamp(56., 236.);
            let btn = a.inner(x - bw, h - footer + 11., bw, 34.);
            s.round(
                btn,
                7.,
                if c.selected { "accent" } else { "input" },
                "border",
            );
            s.center(
                btn,
                &c.title,
                13.,
                if c.selected { "white" } else { "text" },
            );
            if !c.disabled {
                s.hit(btn, &c.id, 7.);
            }
            x -= bw + 8.;
        }
    }
    s.end_clip();
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sections_and_values_have_independent_scroll_positions() {
        let mut p = Panel {
            kind: "settings".into(),
            ..Default::default()
        };
        for i in 0..20 {
            p.items.push(Command {
                aux: "section".into(),
                id: format!("section:{i}"),
                ..Default::default()
            });
        }
        for i in 0..30 {
            p.items.push(Command {
                aux: "toggle".into(),
                id: format!("field:{i}"),
                ..Default::default()
            });
        }
        let mut scene = Scene::new();
        draw(
            &mut scene,
            rect(0., 0., 720., 460.),
            &Request::default(),
            &p,
        );
        scene.validate().unwrap();
        assert_eq!(scene.scrolls.len(), 2);
        assert!(scene.scrolls.iter().all(|s| s.max > 0.));
        assert!(!scene
            .draw
            .iter()
            .any(|op| matches!(op,Paint::Hit(_,id,_) if id=="field:29")));
    }
}
