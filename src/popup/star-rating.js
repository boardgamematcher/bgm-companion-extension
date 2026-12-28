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
      p.setAttribute('fill', 'var(--bgm-amber)');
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
      fg.setAttribute('fill', 'var(--bgm-amber)');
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

    const radios = [];
    const slots = [];

    function updateRovingTabindex(activeBtn) {
      let targetIdx = radios.findIndex((r) => r.value === currentValue);
      if (targetIdx === -1 && activeBtn) {
        targetIdx = radios.findIndex((r) => r.btn === activeBtn);
      }
      if (targetIdx === -1) targetIdx = 0;
      radios.forEach((entry, idx) => {
        entry.btn.setAttribute('tabindex', idx === targetIdx ? '0' : '-1');
      });
    }

    function updateVisuals(activeBtn = null) {
      const displayVal = hoverValue != null ? hoverValue : currentValue;
      radios.forEach((entry) => {
        entry.btn.setAttribute('aria-checked', String(currentValue === entry.value));
      });
      updateRovingTabindex(activeBtn);
      slots.forEach((entry) => {
        const fillType =
          displayVal >= entry.rightVal ? 'full' : displayVal >= entry.leftVal ? 'half' : 'empty';
        if (entry.fillType === fillType) return;
        entry.fillType = fillType;
        const nextSvg = createStarSvg(doc, fillType, size);
        entry.svg.replaceWith(nextSvg);
        entry.svg = nextSvg;
      });
    }

    function selectRadioAt(idx) {
      const target = radios[idx];
      if (!target) return;
      currentValue = target.value;
      hoverValue = null;
      updateVisuals(target.btn);
      target.btn.focus();
      onRate(currentValue);
    }

    function handleRadioKeydown(idx, e) {
      let nextIdx = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        nextIdx = (idx + 1) % radios.length;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        nextIdx = (idx - 1 + radios.length) % radios.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = radios.length - 1;
      } else if (e.key === 'Delete' || e.key === 'Backspace' || e.key === '0') {
        e.preventDefault();
        e.stopPropagation();
        if (currentValue !== 0) {
          currentValue = 0;
          hoverValue = null;
          updateVisuals(radios[idx].btn);
          onRate(0);
        }
        return;
      }
      if (nextIdx === null) return;
      e.preventDefault();
      e.stopPropagation();
      selectRadioAt(nextIdx);
    }

    function createHalfButton(val) {
      const idx = radios.length;
      const isLeft = val % 1 !== 0;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = `bgm-star-half ${isLeft ? 'bgm-star-half--left' : 'bgm-star-half--right'}`;
      btn.setAttribute('aria-label', `${val} / 5`);
      btn.setAttribute('role', 'radio');
      btn.addEventListener('mouseenter', () => {
        hoverValue = val;
        updateVisuals(doc.activeElement);
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = currentValue === val ? 0 : val;
        currentValue = next;
        hoverValue = null;
        updateVisuals(btn);
        onRate(next);
      });
      btn.addEventListener('keydown', (e) => handleRadioKeydown(idx, e));
      radios.push({ btn, value: val });
      return btn;
    }

    for (let i = 1; i <= 5; i += 1) {
      const slot = doc.createElement('span');
      slot.className = 'bgm-star-slot';
      slot.style.width = `${Math.max(24, size)}px`;
      slot.style.height = `${Math.max(24, size)}px`;

      const leftVal = i - 0.5;
      const rightVal = i;
      const left = createHalfButton(leftVal);
      const right = createHalfButton(rightVal);
      const svg = createStarSvg(doc, 'empty', size);

      slot.appendChild(left);
      slot.appendChild(right);
      slot.appendChild(svg);
      slots.push({ slot, svg, leftVal, rightVal, fillType: 'empty' });
      wrap.appendChild(slot);
    }

    wrap.addEventListener('mouseleave', () => {
      if (hoverValue !== null) {
        hoverValue = null;
        updateVisuals(doc.activeElement);
      }
    });

    updateVisuals();
    wrap.setValue = (nextVal) => {
      currentValue = normalizeFiveStar(nextVal);
      hoverValue = null;
      updateVisuals();
    };
    return wrap;
  }

  const api = { normalizeFiveStar, createStarRatingWidget };
  root.BgmStarRating = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
