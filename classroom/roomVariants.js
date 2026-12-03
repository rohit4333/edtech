/* Applies the server-owned room variant to the classroom shell.
 *
 * The server only sends enums: palette, layout, motif and radius. This file
 * validates them against the same allowlist before touching the DOM, so a
 * malformed or old payload can never inject CSS, a class or arbitrary text.
 * Both roles receive the same variant for a session.
 */
(function () {
  'use strict';

  var PALETTES = ['paper', 'mist', 'sage', 'sand', 'lilac', 'wheat'];
  var LAYOUTS = ['rail-right', 'rail-left'];
  var MOTIFS = ['grid', 'dots', 'rules', 'arcs'];
  var RADII = ['soft', 'crisp'];
  var current = null;

  function pick(value, allowed, fallback) {
    var next = String(value || '').toLowerCase();
    return allowed.indexOf(next) !== -1 ? next : fallback;
  }

  function safeId(value) {
    return String(value || '')
      .replace(/[^A-Za-z0-9_-]/g, '')
      .slice(0, 80);
  }

  function apply(variant) {
    if (!variant || typeof variant !== 'object') return false;
    var next = {
      palette: pick(variant.palette, PALETTES, 'paper'),
      layout: pick(variant.layout, LAYOUTS, 'rail-right'),
      motif: pick(variant.motif, MOTIFS, 'grid'),
      radius: pick(variant.radius, RADII, 'soft'),
      id: safeId(variant.id),
    };
    var signature = [next.palette, next.layout, next.motif, next.radius, next.id].join('|');
    if (current === signature) return false;
    current = signature;

    var root = document.documentElement;
    root.setAttribute('data-room-variant', next.id || next.palette);
    root.setAttribute('data-room-palette', next.palette);
    root.setAttribute('data-room-layout', next.layout);
    root.setAttribute('data-room-motif', next.motif);
    root.setAttribute('data-room-radius', next.radius);

    /* Tests and future surfaces can react without re-reading the DOM. */
    try {
      window.dispatchEvent(
        new CustomEvent('mathify:room-variant', {
          detail: {
            palette: next.palette,
            layout: next.layout,
            motif: next.motif,
            radius: next.radius,
          },
        })
      );
    } catch (error) {
      /* Older browsers still get the visual change. */
    }
    return true;
  }

  function currentVariant() {
    var root = document.documentElement;
    return {
      palette: root.getAttribute('data-room-palette'),
      layout: root.getAttribute('data-room-layout'),
      motif: root.getAttribute('data-room-motif'),
      radius: root.getAttribute('data-room-radius'),
    };
  }

  window.MathifyRoomVariant = {
    apply: apply,
    current: currentVariant,
    palettes: PALETTES.slice(),
    layouts: LAYOUTS.slice(),
    motifs: MOTIFS.slice(),
    radii: RADII.slice(),
  };
})();
