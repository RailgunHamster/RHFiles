//! The layout cost depends on the viewport, not on the length of the directory.
use std::ops::Range;
#[derive(Clone, Copy, Debug)]
pub struct Grid {
    pub columns: usize,
    pub stride: f32,
    pub cell_width: f32,
    pub gap: f32,
    pub count: usize,
}
fn clean(v: f32) -> f32 {
    if v.is_finite() {
        v.max(0.)
    } else {
        0.
    }
}
impl Grid {
    pub fn new(width: f32, min_cell: f32, height: f32, gap: f32, count: usize) -> Self {
        let w = clean(width);
        let g = clean(gap);
        let columns = (((w + g) / (clean(min_cell).max(1.) + g)).floor() as usize).clamp(1, 256);
        Self {
            columns,
            stride: clean(height).max(1.) + g,
            cell_width: ((w + g) / columns as f32 - g).max(0.),
            gap: g,
            count,
        }
    }
    pub fn height(self) -> f32 {
        (self.count.div_ceil(self.columns) as f32 * self.stride - self.gap).max(0.)
    }
    pub fn max_scroll(self, viewport: f32) -> f32 {
        (self.height() - clean(viewport)).max(0.)
    }
    pub fn visible(self, offset: f32, viewport: f32, overscan: usize) -> Range<usize> {
        if self.count == 0 || clean(viewport) == 0. || self.cell_width <= 0. {
            return 0..0;
        }
        let top = clean(offset).min(self.max_scroll(viewport));
        let start = (top / self.stride).floor() as usize;
        let end = ((top + viewport) / self.stride).ceil() as usize;
        start
            .saturating_sub(overscan)
            .saturating_mul(self.columns)
            .min(self.count)
            ..end
                .saturating_add(overscan)
                .saturating_mul(self.columns)
                .min(self.count)
    }
    pub fn item(self, i: usize) -> Option<[f32; 4]> {
        (i < self.count).then(|| {
            [
                (i % self.columns) as f32 * (self.cell_width + self.gap),
                (i / self.columns) as f32 * self.stride,
                self.cell_width,
                self.stride - self.gap,
            ]
        })
    }
    pub fn hit(self, x: f32, y: f32) -> Option<usize> {
        if x < 0. || y < 0. || !x.is_finite() || !y.is_finite() || self.cell_width <= 0. {
            return None;
        }
        let col = (x / (self.cell_width + self.gap)) as usize;
        if col >= self.columns {
            return None;
        }
        let i = ((y / self.stride) as usize)
            .checked_mul(self.columns)?
            .checked_add(col)?;
        let [left, top, w, h] = self.item(i)?;
        (x >= left && x < left + w && y >= top && y < top + h).then_some(i)
    }
    pub fn reveal(self, i: usize, offset: f32, viewport: f32) -> f32 {
        let view = clean(viewport);
        let mut top = clean(offset);
        if let Some([_, y, _, h]) = self.item(i) {
            top = top.max(y + h - view).min(y);
        }
        top.min(self.max_scroll(view))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn empty_and_nonfinite() {
        let grid = Grid::new(0., 0., f32::NAN, 1., 0);
        assert_eq!(grid.height(), 0.);
        assert_eq!(grid.hit(0., 0.), None);
        assert!(grid.visible(0., 12., 1).is_empty());
        assert_eq!(grid.max_scroll(-12.), 0.);
    }
    #[test]
    fn gaps_and_trailing_holes() {
        let g = Grid::new(320., 100., 40., 10., 7);
        assert_eq!(g.columns, 3);
        assert_eq!(g.height(), 140.);
        assert_eq!(g.hit(100., 5.), None);
        assert_eq!(g.hit(110., 45.), None);
        assert_eq!(g.hit(110., 51.), Some(4));
        assert_eq!(g.hit(110., 105.), None);
        assert_eq!(g.reveal(6, 0., 80.), 60.);
        assert_eq!(g.reveal(0, 60., 80.), 0.);
    }
    #[test]
    fn bounded_windows_for_large_lists() {
        let g = Grid::new(600., 600., 30., 0., 100_000);
        assert_eq!(g.visible(0., 600., 2), 0..22);
        assert_eq!(g.visible(1.0e8, 600., 2), 99_978..100_000);
        for i in [0, 1, 999, 10_000, 99_999] {
            let s = g.reveal(i, 0., 600.);
            assert!(g.visible(s, 600., 0).contains(&i));
        }
    }
}
