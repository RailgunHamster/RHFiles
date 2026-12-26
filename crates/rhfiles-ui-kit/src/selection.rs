//! Input policy shared across details, cards, thumbnails, touch and both panes.
use std::collections::BTreeSet;
#[derive(Default, Clone, Debug, PartialEq)]
pub struct Selection {
    pub indices: BTreeSet<usize>,
    pub anchor: Option<usize>,
    pub focus: Option<usize>,
}
impl Selection {
    pub fn clear(&mut self) {
        *self = Self::default()
    }
    pub fn click(&mut self, i: usize, count: usize, ctrl: bool, shift: bool) {
        if i >= count {
            return;
        }
        if shift {
            let from = self
                .anchor
                .or(self.focus)
                .filter(|f| *f < count)
                .unwrap_or(i);
            if !ctrl {
                self.indices.clear();
            }
            self.indices.extend(from.min(i)..=from.max(i));
            self.anchor = Some(from);
        } else {
            if !ctrl {
                self.indices.clear();
            }
            if !self.indices.insert(i) {
                self.indices.remove(&i);
            }
            self.anchor = Some(i);
        }
        self.focus = Some(i);
    }
    pub fn context(&mut self, i: usize, count: usize) {
        if !self.indices.contains(&i) {
            self.click(i, count, false, false)
        } else if i < count {
            self.focus = Some(i);
        }
    }
    pub fn jump(
        &mut self,
        key: &str,
        count: usize,
        columns: usize,
        page: usize,
        ctrl: bool,
        shift: bool,
    ) -> Option<usize> {
        let last = count.checked_sub(1)?;
        let columns = columns.max(1);
        let current = self.focus.or(self.anchor).filter(|f| *f < count);
        let i = current.unwrap_or(0);
        let d = page.max(1).saturating_mul(columns);
        let next = match key {
            "Home" => 0,
            "End" => last,
            "ArrowUp" => {
                if i < columns {
                    i
                } else {
                    i - columns
                }
            }
            "ArrowDown" => i.saturating_add(columns).min(last),
            "ArrowLeft" => i.saturating_sub(1),
            "ArrowRight" => i.saturating_add(1).min(last),
            "PageUp" => i.saturating_sub(d),
            "PageDown" => i.saturating_add(d).min(last),
            _ => return None,
        };
        let j = if current.is_none() && key.starts_with("Arrow") {
            0
        } else {
            next
        };
        if ctrl && !shift {
            self.focus = Some(j)
        } else {
            self.click(j, count, ctrl, shift);
        }
        Some(j)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn right_click_keeps_multiple_selection_and_anchor() {
        let mut s = Selection::default();
        s.click(1, 7, false, false);
        s.click(4, 7, true, false);
        s.context(1, 7);
        assert_eq!(s.indices, BTreeSet::from([1, 4]));
        s.click(6, 7, true, true);
        assert_eq!(s.indices, BTreeSet::from([1, 4, 5, 6]));
        s.context(2, 7);
        assert_eq!(s.indices, BTreeSet::from([2]));
    }
    #[test]
    fn shift_arrow_expands_and_contracts_from_focus() {
        let mut s = Selection::default();
        s.click(3, 8, false, false);
        s.jump("ArrowDown", 8, 3, 4, false, true);
        assert_eq!(s.indices, BTreeSet::from([3, 4, 5, 6]));
        s.jump("ArrowUp", 8, 3, 4, false, true);
        assert_eq!(s.indices, BTreeSet::from([3]));
        s.jump("End", 8, 3, 4, true, false);
        assert_eq!(s.indices, BTreeSet::from([3]));
        assert_eq!(s.focus, Some(7));
        assert!(s.jump("Home", 0, 1, 5, false, false).is_none());
    }
}
