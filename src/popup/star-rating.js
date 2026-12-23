// Naked Letterboxd-style 5-star half-star rating widget (0.5★..5.0★, BGM-1578).
// Loaded via <script src="star-rating.js"> in popup.html and CommonJS require() in Jest.
(function (root) {
  const STAR_PATH =
    'M12 2.2l2.95 5.98 6.6.96-4.77 4.65 1.13 6.57L12 17.25l-5.91 3.11 1.13-6.57-4.77-4.65 6.6-.96L12 2.2z';

  let clipCounter = 0;

  function normalizeFiveStar(raw) {
    if (raw == null || raw === '') return 0;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 0;
    const scaled = n > 5 ? n / 2 : n;
    const rounded = Math.round(scaled * 2) / 2;
    return Math.max(0.5, Math.min(5, rounded));
  }

  function createStarSvg(doc, fillType, size) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');

    if (fillType === 'full') {
      const p = doc.createElementNS(ns, 'path');
      p.setAttribute('d', STAR_PATH);
      p.setAttribute('fill', 'var(--bgm-green)');
      svg.appendChild(p);
      return svg;
    }

    if (fillType === 'half') {
      clipCounter += 1;
      const cid = `bgm-half-star-${clipCounter}`;
      const defs = doc.createElementNS(ns, 'defs');
      const cp = doc.createElementNS(ns, 'clipPath');
      cp.setAttribute('id', cid);
      const rect = doc.createElementNS(ns, 'rect');
      rect.setAttribute('x', '0');
      rect.setAttribute('y', '0');
      rect.setAttribute('width', '12');
      rect.setAttribute('height', '24');
      cp.appendChild(rect);
      defs.appendChild(cp);
      svg.appendChild(defs);

      const bg = doc.createElementNS(ns, 'path');
      bg.setAttribute('d', STAR_PATH);
      bg.setAttribute('fill', 'var(--bgm-border-active)');
      svg.appendChild(bg);

      const fg = doc.createElementNS(ns, 'path');
      fg.setAttribute('d', STAR_PATH);
      fg.setAttribute('fill', 'var(--bgm-green)');
      fg.setAttribute('clip-path', `url(#${cid})`);
      svg.appendChild(fg);
      return svg;
    }

    const empty = doc.createElementNS(ns, 'path');
    empty.setAttribute('d', STAR_PATH);
    empty.setAttribute('fill', 'var(--bgm-border-active)');
    svg.appendChild(empty);
    return svg;
  }

  function createStarRatingWidget({
    doc = typeof document !== 'undefined' ? document : null,
    value = 0,
    size = 14,
    ariaLabel = 'Rate game out of 5 stars',
    onRate = () => {},
  } = {}) {
    let currentValue = normalizeFiveStar(value);
    let hoverValue = null;

    const wrap = doc.createElement('span');
    wrap.className = 'bgm-stars-naked';
    wrap.setAttribute('role', 'radiogroup');
    wrap.setAttribute('aria-label', ariaLabel);

    function renderStars() {
      const displayVal = hoverValue != null ? hoverValue : currentValue;
      wrap.innerHTML = '';
      for (let i = 1; i <= 5; i += 1) {
        const slot = doc.createElement('span');
        slot.className = 'bgm-star-slot';
        slot.style.width = `${size}px`;
        slot.style.height = `${size}px`;

        const leftVal = i - 0.5;
        const rightVal = i;

        const left = doc.createElement('button');
        left.type = 'button';
        left.className = 'bgm-star-half bgm-star-half--left';
        left.setAttribute('aria-label', `${leftVal} / 5`);
        left.setAttribute('aria-checked', String(currentValue === leftVal));
        left.setAttribute('role', 'radio');
        left.addEventListener('mouseenter', () => {
          hoverValue = leftVal;
          renderStars();
        });
        left.addEventListener('click', (e) => {
          e.stopPropagation();
          const next = currentValue === leftVal ? 0 : leftVal;
          currentValue = next;
          hoverValue = null;
          renderStars();
          onRate(next);
        });

        const right = doc.createElement('button');
        right.type = 'button';
        right.className = 'bgm-star-half bgm-star-half--right';
        right.setAttribute('aria-label', `${rightVal} / 5`);
        right.setAttribute('aria-checked', String(currentValue === rightVal));
        right.setAttribute('role', 'radio');
        right.addEventListener('mouseenter', () => {
          hoverValue = rightVal;
          renderStars();
        });
        right.addEventListener('click', (e) => {
          e.stopPropagation();
          const next = currentValue === rightVal ? 0 : rightVal;
          currentValue = next;
          hoverValue = null;
          renderStars();
          onRate(next);
        });

        const fillType = displayVal >= rightVal ? 'full' : displayVal >= leftVal ? 'half' : 'empty';
        slot.appendChild(left);
        slot.appendChild(right);
        slot.appendChild(createStarSvg(doc, fillType, size));
        wrap.appendChild(slot);
      }
    }

    wrap.addEventListener('mouseleave', () => {
      if (hoverValue !== null) {
        hoverValue = null;
        renderStars();
      }
    });

    renderStars();
    wrap.setValue = (nextVal) => {
      currentValue = normalizeFiveStar(nextVal);
      hoverValue = null;
      renderStars();
    };
    return wrap;
  }

  const api = { normalizeFiveStar, createStarRatingWidget };
  root.BgmStarRating = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
