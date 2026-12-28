//! Small stroke icons in a 24-point coordinate system, scaled for the current
//! DPI. No dependency on emoji, web fonts, or remote image services.
use egui::{pos2, Color32 as C, Painter, Rect, Shape, Stroke, StrokeKind};
pub fn draw(
    labels: &mut crate::text::Text,
    p: &Painter,
    b: Rect,
    id: &str,
    mut color: C,
    dark: bool,
) {
    if !p.clip_rect().intersects(b) || b.width() < 1. {
        return;
    }
    let unit = b.width().min(b.height()) / 24.;
    let xy = |x: f32, y: f32| {
        pos2(
            b.center().x + (x - 12.) * unit,
            b.center().y + (y - 12.) * unit,
        )
    };
    let size = |x: f32, y: f32, w: f32, h: f32| Rect::from_min_max(xy(x, y), xy(x + w, y + h));
    let width = (1.8 * unit).clamp(1., 3.7);
    let stroke = Stroke::new(width, color);
    let line = |a: &[(f32, f32)]| {
        p.add(Shape::line(
            a.iter().map(|&(x, y)| xy(x, y)).collect(),
            stroke,
        ));
    };
    let circ = |x: f32, y: f32, r: f32| {
        p.circle_stroke(xy(x, y), r * unit, stroke);
    };
    let dot = |x: f32, y: f32, r: f32| {
        p.circle_filled(xy(x, y), r * unit, color);
    };
    let border = |x: f32, y: f32, w: f32, h: f32, r: f32| {
        p.rect_stroke(size(x, y, w, h), r * unit, stroke, StrokeKind::Middle);
    };
    let shade = if dark {
        C::from_rgb(36, 43, 55)
    } else {
        C::WHITE
    };
    match id {
        "folder" => {
            let rim = C::from_rgb(224, 160, 53);
            p.rect_filled(size(1.8, 4., 10., 9.), 2.4 * unit, rim);
            p.rect_filled(
                size(1.8, 6.3, 20.4, 14.),
                2.4 * unit,
                C::from_rgb(249, 197, 92),
            );
            p.rect_stroke(
                size(1.8, 6.3, 20.4, 14.),
                2.4 * unit,
                Stroke::new(unit.max(0.65), rim),
                StrokeKind::Inside,
            );
            p.rect_filled(
                size(3., 8., 18., 1.7),
                0.4 * unit,
                C::from_rgb(255, 229, 161),
            );
        }
        "folderLine" | "newFolder" => line(&[
            (2., 5.),
            (10., 5.),
            (12., 7.),
            (22., 7.),
            (22., 20.),
            (2., 20.),
            (2., 5.),
        ]),
        "back" => line(&[(15., 4.), (7., 12.), (15., 20.)]),
        "forward" => line(&[(9., 4.), (17., 12.), (9., 20.)]),
        "down" => line(&[(4., 9.), (12., 17.), (20., 9.)]),
        "up" => {
            line(&[(4., 11.), (12., 3.), (20., 11.)]);
            line(&[(12., 3.), (12., 21.)]);
        }
        "home" => {
            line(&[(2., 11.), (12., 3.), (22., 11.)]);
            line(&[
                (4., 10.),
                (4., 21.),
                (10., 21.),
                (10., 14.),
                (14., 14.),
                (14., 21.),
                (20., 21.),
                (20., 10.),
            ]);
        }
        "star" | "starFill" => {
            let points: Vec<_> = (0..10)
                .map(|i| {
                    let a = (i as f32 * 36. - 90.).to_radians();
                    let radius = if i % 2 == 0 { 10.5 } else { 5.1 };
                    xy(12. + radius * a.cos(), 12. + radius * a.sin())
                })
                .collect();
            if id == "starFill" {
                for i in 0..10 {
                    p.add(Shape::convex_polygon(
                        vec![xy(12., 12.), points[i], points[(i + 1) % 10]],
                        color,
                        Stroke::NONE,
                    ));
                }
            }
            p.add(Shape::closed_line(points, stroke));
        }
        "search" => {
            circ(10., 10., 7.);
            line(&[(15., 15.), (21., 21.)]);
        }
        "check" | "checked" => {
            if id == "checked" {
                dot(12., 12., 10.);
                p.add(Shape::line(
                    vec![xy(7., 12.), xy(11., 16.), xy(17., 8.)],
                    Stroke::new(width, C::WHITE),
                ));
            } else {
                line(&[(4., 12.), (10., 18.), (20., 5.)]);
            }
        }
        "close" | "cancel" => {
            line(&[(5., 5.), (19., 19.)]);
            line(&[(19., 5.), (5., 19.)]);
        }
        "plus" | "new" => {
            line(&[(3., 12.), (21., 12.)]);
            line(&[(12., 3.), (12., 21.)]);
        }
        "cut" => {
            circ(6., 6., 3.4);
            circ(6., 18., 3.4);
            line(&[(8.5, 8.), (21., 20.)]);
            line(&[(8.5, 16.), (21., 4.)]);
        }
        "copy" => {
            border(8., 8., 13., 13., 2.);
            line(&[(4., 16.), (3., 16.), (3., 3.), (16., 3.), (16., 5.)]);
        }
        "paste" | "clipboard" | "tasks" => {
            border(4., 5., 16., 17., 2.);
            p.rect_filled(size(8., 2., 8., 5.), unit, shade);
            border(8., 2., 8., 5., 1.);
            line(&[(8., 12.), (16., 12.)]);
            line(&[(8., 16.), (13., 16.)]);
        }
        "trash" | "delete" => {
            line(&[(2., 6.), (22., 6.)]);
            line(&[(5., 6.), (7., 21.), (17., 21.), (19., 6.)]);
            line(&[(9., 6.), (9., 3.), (15., 3.), (15., 6.)]);
        }
        "rename" | "edit" => {
            line(&[
                (4., 16.),
                (17., 3.),
                (21., 7.),
                (8., 20.),
                (3., 21.),
                (4., 16.),
            ]);
            line(&[(14., 6.), (18., 10.)]);
        }
        "refresh" => {
            line(&[(20., 3.), (20., 10.), (13., 10.)]);
            let v: Vec<_> = (0..=24)
                .map(|i| {
                    let a = (-20. - i as f32 * 12.6).to_radians();
                    xy(12. + 8.6 * a.cos(), 12. + 8.6 * a.sin())
                })
                .collect();
            p.add(Shape::line(v, stroke));
        }
        "sort" => {
            line(&[(3., 5.), (21., 5.)]);
            line(&[(3., 12.), (16., 12.)]);
            line(&[(3., 19.), (10., 19.)]);
        }
        "menu" | "details" | "list" => {
            for y in [5., 12., 19.] {
                line(&[(3., y), (21., y)])
            }
        }
        "kebab" | "moreVertical" => {
            for y in [5., 12., 19.] {
                dot(12., y, 1.8)
            }
        }
        "more" => {
            for x in [5., 12., 19.] {
                dot(x, 12., 1.8)
            }
        }
        "grid" | "cards" | "group" | "apps" | "thumbnails" => {
            for x in [3., 14.] {
                for y in [3., 14.] {
                    border(x, y, 7., 7., 1.3);
                    if id == "thumbnails" {
                        line(&[(x + 1., y + 6.), (x + 4., y + 3.), (x + 6., y + 5.)]);
                    }
                }
            }
        }
        "columns" => {
            for x in [2., 10., 18.] {
                border(x, 4., 4., 16., 1.)
            }
        }
        "split" | "dual" | "preview" | "layoutColumns" => {
            border(2., 4., 20., 16., 1.6);
            line(&[(12., 4.), (12., 20.)]);
        }
        "expand" => {
            line(&[(3., 10.), (3., 3.), (10., 3.)]);
            line(&[(14., 3.), (21., 3.), (21., 10.)]);
            line(&[(3., 14.), (3., 21.), (10., 21.)]);
            line(&[(14., 21.), (21., 21.), (21., 14.)]);
        }
        "theme" | "settings" => {
            circ(12., 12., if id == "settings" { 4. } else { 6. });
            if id == "settings" {
                circ(12., 12., 8.4)
            }
            for i in 0..8 {
                let a = i as f32 * std::f32::consts::FRAC_PI_4;
                let (dy, dx) = a.sin_cos();
                line(&[
                    (12. + 8. * dx, 12. + 8. * dy),
                    (12. + 11. * dx, 12. + 11. * dy),
                ]);
            }
        }
        "download" | "downloads" => {
            line(&[(12., 2.), (12., 16.)]);
            line(&[(6., 10.), (12., 16.), (18., 10.)]);
            line(&[(3., 15.), (3., 21.), (21., 21.), (21., 15.)]);
        }
        "video" | "play" => {
            border(2., 5., 20., 14., 3.);
            line(&[(10., 8.), (16., 12.), (10., 16.), (10., 8.)]);
        }
        "image" | "pictures" | "waterfall" => {
            border(2., 3., 20., 18., 2.);
            circ(8., 9., 2.);
            line(&[(2., 19.), (8., 14.), (12., 17.), (17., 12.), (22., 17.)]);
        }
        "audio" | "music" => {
            circ(5., 17., 3.);
            circ(17., 15., 3.);
            line(&[(8., 17.), (8., 6.), (20., 3.), (20., 15.)]);
        }
        "computer" | "desktop" | "server" | "device" | "devices" => {
            border(2., 4., if id == "devices" { 16. } else { 20. }, 12., 2.);
            line(&[(11., 16.), (11., 20.)]);
            line(&[(7., 20.), (15., 20.)]);
            if id == "devices" {
                p.rect_filled(size(16., 9., 6., 12.), unit, shade);
                border(16., 9., 6., 12., 1.);
            }
            if id == "server" {
                line(&[(9., 10.), (16., 10.)]);
                line(&[(13., 7.), (16., 10.), (13., 13.)]);
            }
        }
        "drive" | "storage" | "disk" => {
            border(2., 3., 20., 18., 3.);
            line(&[(2., 12.), (22., 12.)]);
            line(&[(6., 7.), (13., 7.)]);
            dot(17., 7., 1.);
            dot(17., 16., 1.);
            dot(7., 16., 1.);
        }
        "network" => {
            border(8., 2., 8., 6., 1.);
            border(2., 16., 7., 6., 1.);
            border(15., 16., 7., 6., 1.);
            line(&[(12., 8.), (12., 12.)]);
            line(&[(5., 16.), (5., 12.), (19., 12.), (19., 16.)]);
        }
        "nearby" | "transfer" | "share" => {
            line(&[(3., 7.), (21., 7.), (16., 2.)]);
            line(&[(21., 17.), (3., 17.), (8., 22.)]);
        }
        "archive" | "zip" => {
            border(2., 3., 20., 4., 1.);
            border(4., 7., 16., 14., 1.);
            line(&[(9., 11.), (15., 11.)]);
        }
        "history" | "recent" | "clock" => {
            circ(12., 12., 9.);
            line(&[(12., 6.), (12., 12.), (17., 15.)]);
        }
        "chart" | "usage" => {
            circ(12., 12., 9.);
            line(&[(12., 3.), (12., 12.), (21., 12.)]);
            line(&[(12., 12.), (17., 19.)]);
        }
        "hidden" | "eye" => {
            line(&[
                (2., 12.),
                (6., 7.),
                (12., 5.),
                (18., 7.),
                (22., 12.),
                (18., 17.),
                (12., 19.),
                (6., 17.),
                (2., 12.),
            ]);
            circ(12., 12., 3.);
        }
        "pin" => {
            line(&[
                (6., 3.),
                (18., 3.),
                (16., 6.),
                (16., 11.),
                (20., 15.),
                (4., 15.),
                (8., 11.),
                (8., 6.),
                (6., 3.),
            ]);
            line(&[(12., 15.), (12., 22.)]);
        }
        "help" | "info" => {
            circ(12., 12., 9.);
            labels.draw(
                p,
                b,
                if id == "help" { "?" } else { "i" },
                13. * unit,
                color,
                0,
                false,
            );
        }
        "scan" => {
            for x in [-1., 1.] {
                for y in [-1., 1.] {
                    line(&[
                        (12. + 5. * x, 12. + 9. * y),
                        (12. + 9. * x, 12. + 9. * y),
                        (12. + 9. * x, 12. + 5. * y),
                    ]);
                }
            }
            line(&[(4., 12.), (20., 12.)]);
        }
        "cloud" => {
            let pts: Vec<_> = [
                (7., 19.),
                (4., 18.),
                (2., 15.),
                (3., 11.),
                (6., 10.),
                (7., 6.),
                (11., 4.),
                (15., 5.),
                (18., 10.),
                (21., 11.),
                (22., 15.),
                (20., 18.),
                (17., 19.),
                (7., 19.),
            ]
            .into_iter()
            .map(|(x, y)| xy(x, y))
            .collect();
            p.add(Shape::line(pts, stroke));
        }
        _ => {
            color = match id {
                "pdf" => C::from_rgb(225, 71, 80),
                "apk" => C::from_rgb(48, 146, 109),
                "code" => C::from_rgb(188, 123, 62),
                _ => color,
            };
            let pts = [
                (5., 2.),
                (14., 2.),
                (20., 8.),
                (20., 22.),
                (5., 22.),
                (5., 2.),
            ]
            .map(|(x, y)| xy(x, y));
            p.add(Shape::line(pts.to_vec(), Stroke::new(width, color)));
            p.add(Shape::line(
                vec![xy(14., 2.), xy(14., 8.), xy(20., 8.)],
                Stroke::new(width, color),
            ));
            if matches!(id, "pdf" | "apk" | "code" | "txt" | "md") {
                let text = if id == "code" {
                    "<>".into()
                } else {
                    id.to_uppercase()
                };
                labels.draw(
                    p,
                    Rect::from_center_size(xy(12., 15.), b.size()),
                    &text,
                    7. * unit,
                    color,
                    0,
                    false,
                );
            }
        }
    }
}
