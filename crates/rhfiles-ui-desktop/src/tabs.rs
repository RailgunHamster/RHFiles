//! Desktop tab strips. Use natural widths like .tab-bar, and page by whole
//! rows when the selected tab would otherwise disappear beyond the third row.
use rhfiles_ui_kit::*;

const GAP: f32 = 5.;
const PAD: f32 = 10.;
const STEP: f32 = 36.;

fn width(tab: &Command) -> f32 {
    let chrome = 14.
        + if tab.icon.is_empty() { 0. } else { 19. }
        + if tab.aux.is_empty() { 13. } else { 34. };
    let natural = (advance(&tab.title, 12.5) + chrome + 1.).clamp(96., 320.);
    // A long leaf may exceed the normal cap. Leave room for the leading
    // fade and for wider Latin capitals. Never shorten the navigation path.
    let leaf = tab
        .title
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("");
    let leaf_width: f32 = leaf
        .chars()
        .take(512)
        .map(|c| match c {
            'W' | 'M' | 'w' | 'm' | '@' | '%' => 12.5,
            c if c.is_ascii_uppercase() => 9.5,
            c if c.is_ascii() => 7.8,
            _ => 13.,
        })
        .sum();
    natural.max(leaf_width + chrome + if leaf == tab.title { 2. } else { 14. })
}

pub(super) fn draw(s: &mut Scene, b: Bounds, p: &Pane, i: usize) -> f32 {
    let max_rows = if b.h < 300. {
        1
    } else if b.h < 450. {
        2
    } else {
        3
    };
    let room = (b.w - PAD * 2.).max(0.);
    // Keep both controls outside the last tab, even in a narrow split.
    let reserve = if room >= 112. { 64. } else { 32. };
    let usable = (room - reserve).max(0.);
    let mut rows = vec![Vec::new()];
    let mut x = 0.;
    let mut active = 0;
    for (index, tab) in p.tabs.iter().enumerate() {
        let w = width(tab).min(usable);
        if x > 0. && x + w > usable {
            rows.push(Vec::new());
            x = 0.;
        }
        if tab.selected {
            active = rows.len() - 1;
        }
        rows.last_mut().unwrap().push((tab, x, w));
        let boundary =
            !tab.icon.is_empty() && p.tabs.get(index + 1).is_some_and(|t| t.icon.is_empty());
        x += w + GAP + if boundary { 6. } else { 0. };
    }
    let count = rows.len().min(max_rows);
    let start = (active + 1).saturating_sub(count);
    let height = (42. + STEP * (count - 1) as f32).min(110.);
    let strip = b.inner(0., 0., b.w, height);
    s.fill(strip, "background");
    s.clip(strip);
    let mut last = 0.;
    for (line, row) in rows.iter().skip(start).take(count).enumerate() {
        let y = 6. + STEP * line as f32;
        for &(tab, x, w) in row {
            let a = strip.inner(PAD + x, y, w, 31.);
            last = x + w + GAP;
            if w < 24. {
                continue;
            }
            s.round(a, 8., if tab.selected { "card" } else { "soft" }, "border");
            if tab.selected {
                s.round(a.inner(2., 0., w - 4., 2.), 2., "accent", "");
            }
            s.hit(a, &tab.id, 8.);
            let mut left = 14.;
            if !tab.icon.is_empty() {
                s.icon(a.inner(left, 0., 13., a.h).square(13.), &tab.icon, "accent");
                left += 19.;
            }
            let right = if tab.aux.is_empty() { 13. } else { 34. };
            s.text(
                a.inner(left, 0., w - left - right, a.h),
                &tab.title,
                12.,
                if tab.selected { "text" } else { "muted" },
                TAB_PATH,
                false,
            );
            if !tab.aux.is_empty() && w >= 48. {
                let close = a.inner(w - 30., 5., 20., 21.);
                s.hit(close, &tab.aux, 4.);
                s.icon(close.square(11.), "close", "dim");
            }
        }
    }
    let y = 7. + STEP * (count - 1) as f32;
    let overflow = rows.len() > count || usable < 24.;
    if overflow {
        let more = strip.inner((b.w - PAD - 27.).max(0.), y, 27., 28.);
        s.hit(more, format!("tablist:{i}"), 5.);
        s.icon(more.square(16.), "more", "sub");
    }
    if !overflow || reserve >= 64. {
        let plus = strip.inner(PAD + last, y, 27., 28.);
        s.hit(plus, format!("newtab:{i}"), 6.);
        s.icon(plus.square(15.), "plus", "muted");
    }
    s.end_clip();
    height
}
