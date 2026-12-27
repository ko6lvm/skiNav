((root) => {
  'use strict';

  function svg(paths, size = 20, extraClass = '') {
    const cls = extraClass ? ` class="sn-ico ${extraClass}"` : ' class="sn-ico"';
    return `<svg${cls} width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
  }

  const icons = {
    search: (size = 20) => svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', size),
    back: (size = 20) => svg('<path d="m15 18-6-6 6-6"/>', size),
    close: (size = 20) => svg('<path d="M18 6 6 18M6 6l12 12"/>', size),
    clear: (size = 18) => svg('<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>', size),
    layers: (size = 20) => svg('<path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>', size),
    compassNeedle: (size = 22) =>
      `<svg class="sn-ico sn-compass-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><path class="sn-needle-north" d="M12 3.2L15.4 12H8.6L12 3.2Z" fill="currentColor"/><path class="sn-needle-south" d="M12 20.8L8.6 12H15.4L12 20.8Z" fill="currentColor" opacity="0.32"/><circle cx="12" cy="12" r="1.4" fill="var(--bg-surface)"/></svg>`,
    cube3d: (size = 20) => svg('<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>', size),
    locate: (size = 20) => svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>', size),
    lodge: (size = 20) => svg('<path d="M3 11.5 12 4l9 7.5"/><path d="M5 10v10h14V10"/><path d="M9.5 20v-5h5v5"/>', size),
    directions: (size = 20) => svg('<path d="M12 2.8 21.2 12 12 21.2 2.8 12 12 2.8Z"/><path d="M9.5 13.5v-2.2a1.3 1.3 0 0 1 1.3-1.3h4.2"/><path d="m13 7.8 2.2 2.2-2.2 2.2"/>', size),
    lift: (size = 20) => svg('<path d="M4 7.5 20 3.5"/><path d="M12 5.5v4.5"/><rect x="7.5" y="10" width="9" height="6.5" rx="2"/><path d="M7.5 19h9"/>', size),
    park: (size = 20) => svg('<path d="M3 18.5h18"/><path d="M5 18.5c4.5-1 8-4.5 10.5-10"/><path d="m13 8.5 2.5 0 0 2.5"/><path d="M15.5 8.5V18.5"/>', size),
    patrol: (size = 20) => svg('<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/>', size),
    flag: (size = 20) => svg('<path d="M5 21V4"/><path d="M5 4h11l-2.2 4L16 12H5"/>', size),
    voiceOn: (size = 20) => svg('<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.6 5.4a9.2 9.2 0 0 1 0 13.2"/>', size),
    voiceOff: (size = 20) => svg('<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="m21 9-6 6M15 9l6 6"/>', size),
    history: (size = 20) => svg('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3.2 2"/>', size),
    refresh: (size = 20) => svg('<path d="M20 12a8 8 0 1 1-2.3-5.6L20 8.5"/><path d="M20 3.5v5h-5"/>', size),
    check: (size = 20) => svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>', size),
    warning: (size = 20) => svg('<path d="M12 3.5 21 19.5H3L12 3.5Z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="16.8" r="0.6" fill="currentColor" stroke="none"/>', size),
    undo: (size = 20) => svg('<path d="M9 14 4 9l5-5"/><path d="M4 9h9.5a6.5 6.5 0 1 1 0 13H11"/>', size),
    chevronUp: (size = 20) => svg('<path d="m6 15 6-6 6 6"/>', size),
    chevronDown: (size = 20) => svg('<path d="m6 9 6 6 6-6"/>', size),
    sliders: (size = 20) => svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>', size),
    trail: (size = 20) => svg('<path d="M4 19c2-4 5-4 8-7s6-3 8-7"/><circle cx="6" cy="6" r="1.8" fill="currentColor" stroke="none"/>', size),

    diffIcon(diff, size = 14) {
      const d = String(diff || '').toLowerCase();
      if (d === 'green' || d === 'easy') {
        return `<svg class="sn-diff-ico sn-diff-green" width="${size}" height="${size}" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle cx="10" cy="10" r="6.5" fill="currentColor"/></svg>`;
      }
      if (d === 'blue' || d === 'intermediate') {
        return `<svg class="sn-diff-ico sn-diff-blue" width="${size}" height="${size}" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="13" height="13" rx="2" fill="currentColor"/></svg>`;
      }
      if (d === 'black' || d === 'advanced') {
        return `<svg class="sn-diff-ico sn-diff-black" width="${size}" height="${size}" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M10 2L18 10L10 18L2 10Z" fill="currentColor"/></svg>`;
      }
      if (d === 'double_black' || d === 'expert') {
        return `<svg class="sn-diff-ico sn-diff-double-black" width="${size + 4}" height="${size}" viewBox="0 0 24 20" aria-hidden="true" focusable="false"><path d="M7.2 3L12.6 10L7.2 17L1.8 10Z" fill="currentColor"/><path d="M16.8 3L22.2 10L16.8 17L11.4 10Z" fill="currentColor"/></svg>`;
      }
      return '';
    },

    navArrow(action, size = 32) {
      const a = String(action || 'CONTINUE').toUpperCase();
      switch (a) {
        case 'DEPART':
          return svg('<circle cx="12" cy="18" r="2.2" fill="currentColor" stroke="none"/><path d="M12 15.5V5"/><path d="m7.5 9.5 4.5-4.5 4.5 4.5"/>', size);
        case 'CONTINUE':
          return svg('<path d="M12 19.5V5"/><path d="m7 10 5-5 5 5"/>', size);
        case 'BEAR_LEFT':
          return svg('<path d="M15 20v-5.5L7.5 7"/><path d="M7 13V6.5h6.5"/>', size);
        case 'TURN_LEFT':
          return svg('<path d="M17 20v-7.5a2 2 0 0 0-2-2H6"/><path d="m10 6.5-4 4 4 4"/>', size);
        case 'BEAR_RIGHT':
          return svg('<path d="M9 20v-5.5L16.5 7"/><path d="M17 13V6.5h-6.5"/>', size);
        case 'TURN_RIGHT':
          return svg('<path d="M7 20v-7.5a2 2 0 0 1 2-2h9"/><path d="m14 6.5 4 4-4 4"/>', size);
        case 'BOARD_LIFT':
          return svg('<path d="M4 7.5 20 3.5"/><path d="M12 5.5v4.5"/><rect x="7.5" y="10" width="9" height="6.5" rx="2"/><path d="M7.5 19h9"/>', size);
        case 'EXIT_LIFT':
          return svg('<path d="M5 17.5h14"/><path d="M12 14V5"/><path d="m7.5 9.5 4.5-4.5 4.5 4.5"/><path d="M16 14l2.5 3.5"/>', size);
        case 'WALK':
          return svg('<circle cx="13" cy="5" r="2"/><path d="m11 9-2.5 5 3.5 1.5 1.5 4.5"/><path d="m11 9 4 2.5 2.5 0"/><path d="m8.5 14-2.5 5"/>', size);
        case 'ARRIVE':
          return svg('<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 1 1 13 0c0 4.8-6.5 11-6.5 11Z"/><circle cx="12" cy="10" r="2.3"/>', size);
        default:
          return svg('<path d="M12 19.5V5"/><path d="m7 10 5-5 5 5"/>', size);
      }
    },
  };

  root.SkiNavIcons = icons;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = icons;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
