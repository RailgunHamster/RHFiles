/* Pure virtualized masonry layout, anchor preservation, and filter/sort helpers. */
(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  else root.RHFilesMediaWaterfallLayout = value;
})(globalThis, () => {
  'use strict';

  const DENSITY_PRESETS = Object.freeze({
    large: { mobile: 160, desktop: 240 },
    roomy: { mobile: 120, desktop: 176 },
    standard: { mobile: 92, desktop: 132 },
    dense: { mobile: 68, desktop: 92 },
  });

  function naturalCompare(a, b) {
    const sa = String(a || '');
    const sb = String(b || '');
    const ax = [];
    const bx = [];
    sa.replace(/(\d+)|(\D+)/g, (_, $1, $2) => {
      ax.push([$1 ? Number($1) : Infinity, $2 || '']);
    });
    sb.replace(/(\d+)|(\D+)/g, (_, $1, $2) => {
      bx.push([$1 ? Number($1) : Infinity, $2 || '']);
    });
    while (ax.length && bx.length) {
      const an = ax.shift();
      const bn = bx.shift();
      const nn = (an[0] - bn[0]) || an[1].localeCompare(bn[1]);
      if (nn) return nn;
    }
    return ax.length - bx.length;
  }

  function mulberry32(seed) {
    let a = (Number(seed) >>> 0) || 1;
    return () => {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function seededShuffle(items, seed) {
    const out = items.slice();
    const rand = mulberry32(seed);
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  function computeMasonryLayout(items, containerWidth, options = {}) {
    const list = Array.isArray(items) ? items : [];
    const width = Math.max(1, Number(containerWidth) || 0);
    const density = Object.hasOwn(DENSITY_PRESETS, options.density) ? options.density : 'standard';
    const gap = Math.max(0, Number.isFinite(options.gap) ? options.gap : 6);
    const minRatio = Number.isFinite(options.minRatio) ? options.minRatio : 0.5;
    const maxRatio = Number.isFinite(options.maxRatio) ? options.maxRatio : 2.2;
    const captionHeight = Math.max(0, Number.isFinite(options.captionHeight) ? options.captionHeight : 0);

    const preset = DENSITY_PRESETS[density];
    const targetWidth = width <= 600 ? preset.mobile : preset.desktop;
    const columns = width < 240 ? 1 : Math.max(2, Math.round(width / targetWidth));
    const colWidth = Math.max(1, (width - gap * (columns + 1)) / columns);

    const bottoms = new Array(columns).fill(gap);
    const cells = new Array(list.length);
    const ys = new Float64Array(list.length);
    let maxCellHeight = 0;

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const w = Number(item?.width) || 0;
      const h = Number(item?.height) || 0;
      const rawRatio = w > 0 && h > 0 ? h / w : (item?.kind === 'video' ? 9 / 16 : 0.75);
      const ratio = Math.max(minRatio, Math.min(maxRatio, rawRatio));
      const mediaHeight = Math.round(colWidth * ratio);
      const cellHeight = mediaHeight + captionHeight;

      let col = 0;
      let minY = bottoms[0];
      for (let c = 1; c < columns; c++) {
        if (bottoms[c] < minY) {
          minY = bottoms[c];
          col = c;
        }
      }

      const x = gap + col * (colWidth + gap);
      const y = minY;
      cells[i] = { index: i, item, x, y, w: colWidth, h: cellHeight, mediaHeight, col };
      ys[i] = y;
      bottoms[col] = y + cellHeight + gap;
      if (cellHeight > maxCellHeight) maxCellHeight = cellHeight;
    }

    const totalHeight = list.length ? Math.max(...bottoms) : 0;
    return { cells, ys, totalHeight, maxCellHeight, columns, colWidth, gap, density };
  }

  function lowerBound(arr, target) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function visibleWindowRange(layout, scrollTop, viewHeight, pad = 260) {
    if (!layout || !layout.cells.length) return [0, 0];
    const top = Math.max(0, (Number(scrollTop) || 0) - pad);
    const bottom = (Number(scrollTop) || 0) + Math.max(1, Number(viewHeight) || 0) + pad;
    // Because placement uses shortest-column-first, cell.y is monotonically non-decreasing,
    // and any cell starting before `top` can only intersect [top, bottom] if y + maxCellHeight >= top.
    const from = lowerBound(layout.ys, Math.max(0, top - layout.maxCellHeight));
    const to = lowerBound(layout.ys, bottom);
    return [from, to];
  }

  function anchorAtScroll(layout, scrollTop) {
    if (!layout || !layout.cells.length) return { index: 0, offset: 0 };
    const top = Math.max(0, Number(scrollTop) || 0);
    const idx = Math.min(layout.cells.length - 1, lowerBound(layout.ys, top));
    return { index: idx, offset: top - layout.ys[idx] };
  }

  function scrollForAnchor(layout, anchorIndex, offsetInCell = 0) {
    if (!layout || !layout.cells.length) return 0;
    const clamped = Math.max(0, Math.min(layout.cells.length - 1, Number(anchorIndex) || 0));
    return Math.max(0, layout.ys[clamped] + (Number(offsetInCell) || 0));
  }

  function filterAndSortItems(items, options = {}) {
    const list = Array.isArray(items) ? items : [];
    const mediaType = options.mediaType || 'all';
    const folder = String(options.folder || '').trim();
    const rawQuery = String(options.query || '').trim().toLowerCase();
    const terms = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
    const sort = options.sort || 'modifiedDesc';

    const filtered = list.filter(item => {
      if (!item) return false;
      if (mediaType === 'image' && item.kind !== 'image') return false;
      if (mediaType === 'video' && item.kind !== 'video') return false;
      if (folder) {
        const rel = String(item.relDir || '');
        if (folder === '__root__') {
          if (rel !== '') return false;
        } else if (rel !== folder && !rel.startsWith(folder + '/')) {
          return false;
        }
      }
      if (terms.length) {
        const hay = (String(item.name || '') + ' ' + String(item.relDir || '')).toLowerCase();
        for (const term of terms) {
          if (!hay.includes(term)) return false;
        }
      }
      return true;
    });

    if (sort === 'shuffle') {
      return seededShuffle(filtered, options.seed || 1);
    }

    return filtered.sort((a, b) => {
      switch (sort) {
        case 'modifiedAsc':
          return (a.modifiedTs - b.modifiedTs) || naturalCompare(a.name, b.name);
        case 'createdDesc':
          return (b.createdTs - a.createdTs) || naturalCompare(a.name, b.name);
        case 'nameAsc':
          return naturalCompare(a.name.toLowerCase(), b.name.toLowerCase()) || naturalCompare(a.relDir, b.relDir);
        case 'folderAsc':
          return naturalCompare(String(a.relDir || '').toLowerCase(), String(b.relDir || '').toLowerCase())
            || naturalCompare(a.name.toLowerCase(), b.name.toLowerCase());
        case 'sizeDesc':
          return (b.size - a.size) || naturalCompare(a.name, b.name);
        case 'modifiedDesc':
        default:
          return (b.modifiedTs - a.modifiedTs) || naturalCompare(a.name, b.name);
      }
    });
  }

  return {
    DENSITY_PRESETS,
    naturalCompare,
    seededShuffle,
    computeMasonryLayout,
    lowerBound,
    visibleWindowRange,
    anchorAtScroll,
    scrollForAnchor,
    filterAndSortItems,
  };
});
