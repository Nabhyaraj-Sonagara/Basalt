/* @ds-bundle: {"format":4,"namespace":"Basalt","components":[{"name":"Logo"},{"name":"Icon"},{"name":"Button"},{"name":"Kbd"},{"name":"Tag"},{"name":"Task"},{"name":"Wikilink"},{"name":"Callout"},{"name":"HexAvatar"},{"name":"SearchField"},{"name":"TreeItem"},{"name":"Tabs"},{"name":"CommandPalette"},{"name":"Comb"},{"name":"EmptyState"},{"name":"HoverPreview"},{"name":"SettingRow"},{"name":"Toggle"},{"name":"Select"},{"name":"Toast"}]} */
(function () {
  var React = window.React;
  var h = React.createElement;

  function cx() {
    var out = [];
    for (var i = 0; i < arguments.length; i++) if (arguments[i]) out.push(arguments[i]);
    return out.join(' ');
  }
  function rest(props, omit) {
    var o = {};
    for (var k in props) if (Object.prototype.hasOwnProperty.call(props, k) && omit.indexOf(k) < 0) o[k] = props[k];
    return o;
  }

  /* ---------- Icon ---------- */
  var ICONS = {
    note: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M9 12h6M9 16h4"/>',
    folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/>',
    comb: '<g transform="translate(.6 0)"><path d="M11.71 7.6A1 1 0 0 1 11.71 8.6L10.29 11.06A1 1 0 0 1 9.42 11.56L6.58 11.56A1 1 0 0 1 5.71 11.06L4.29 8.6A1 1 0 0 1 4.29 7.6L5.71 5.14A1 1 0 0 1 6.58 4.64L9.42 4.64A1 1 0 0 1 10.29 5.14Z"/><path d="M18.46 11.5A1 1 0 0 1 18.46 12.5L17.04 14.96A1 1 0 0 1 16.17 15.46L13.33 15.46A1 1 0 0 1 12.46 14.96L11.04 12.5A1 1 0 0 1 11.04 11.5L12.46 9.04A1 1 0 0 1 13.33 8.54L16.17 8.54A1 1 0 0 1 17.04 9.04Z"/><path d="M11.71 15.4A1 1 0 0 1 11.71 16.4L10.29 18.86A1 1 0 0 1 9.42 19.36L6.58 19.36A1 1 0 0 1 5.71 18.86L4.29 16.4A1 1 0 0 1 4.29 15.4L5.71 12.94A1 1 0 0 1 6.58 12.44L9.42 12.44A1 1 0 0 1 10.29 12.94Z"/></g>',
    wikilink: '<path d="M7 4H4v16h3M10.5 7.5H8.5v9h2M17 4h3v16h-3M13.5 7.5h2v9h-2"/>',
    backlinks: '<path d="M3 12h7M7 9l3 3-3 3"/><path d="M15.94 7.82A1.12 1.12 0 0 1 17.06 7.82L19.83 9.43A1.12 1.12 0 0 1 20.4 10.4L20.4 13.6A1.12 1.12 0 0 1 19.83 14.57L17.06 16.18A1.12 1.12 0 0 1 15.94 16.18L13.17 14.57A1.12 1.12 0 0 1 12.6 13.6L12.6 10.4A1.12 1.12 0 0 1 13.17 9.43Z"/>',
    search: '<path d="M9.69 4.47A1.62 1.62 0 0 1 11.31 4.47L15.32 6.78A1.62 1.62 0 0 1 16.13 8.19L16.13 12.81A1.62 1.62 0 0 1 15.32 14.22L11.31 16.53A1.62 1.62 0 0 1 9.69 16.53L5.68 14.22A1.62 1.62 0 0 1 4.87 12.81L4.87 8.19A1.62 1.62 0 0 1 5.68 6.78Z"/><path d="M15.2 15.7L20 20.5"/>',
    tag: '<path d="M2.94 12.63A1.1 1.1 0 0 1 2.94 11.37L5.52 7.68A1.6 1.6 0 0 1 6.83 7L17.17 7A1.6 1.6 0 0 1 18.48 7.68L21.06 11.37A1.1 1.1 0 0 1 21.06 12.63L18.48 16.32A1.6 1.6 0 0 1 17.17 17L6.83 17A1.6 1.6 0 0 1 5.52 16.32Z"/><path d="M8 12h.01"/>',
    daily: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/><path d="M11.71 12.77A0.57 0.57 0 0 1 12.29 12.77L13.7 13.58A0.57 0.57 0 0 1 13.99 14.08L13.99 15.72A0.57 0.57 0 0 1 13.7 16.22L12.29 17.03A0.57 0.57 0 0 1 11.71 17.03L10.3 16.22A0.57 0.57 0 0 1 10.01 15.72L10.01 14.08A0.57 0.57 0 0 1 10.3 13.58Z"/>',
    task: '<path d="M10.94 4.11A2.12 2.12 0 0 1 13.06 4.11L18.3 7.14A2.12 2.12 0 0 1 19.36 8.98L19.36 15.02A2.12 2.12 0 0 1 18.3 16.86L13.06 19.89A2.12 2.12 0 0 1 10.94 19.89L5.7 16.86A2.12 2.12 0 0 1 4.64 15.02L4.64 8.98A2.12 2.12 0 0 1 5.7 7.14Z"/><path d="M8.6 12.2l2.3 2.3 4.5-4.9"/>',
    settings: '<path d="M20.35 10.88A2.25 2.25 0 0 1 20.35 13.13L17.15 18.67A2.25 2.25 0 0 1 15.2 19.79L8.8 19.79A2.25 2.25 0 0 1 6.85 18.67L3.65 13.13A2.25 2.25 0 0 1 3.65 10.88L6.85 5.33A2.25 2.25 0 0 1 8.8 4.21L15.2 4.21A2.25 2.25 0 0 1 17.15 5.33Z"/><circle cx="12" cy="12" r="3"/>',
    'new-note': '<path d="M10.94 4.11A2.12 2.12 0 0 1 13.06 4.11L18.3 7.14A2.12 2.12 0 0 1 19.36 8.98L19.36 15.02A2.12 2.12 0 0 1 18.3 16.86L13.06 19.89A2.12 2.12 0 0 1 10.94 19.89L5.7 16.86A2.12 2.12 0 0 1 4.64 15.02L4.64 8.98A2.12 2.12 0 0 1 5.7 7.14Z"/><path d="M12 8.5v7M8.5 12h7"/>',
    command: '<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M7.5 9.5l2.5 2.5-2.5 2.5M12.5 14.5h4"/>',
    highlight: '<path d="M5 20h14"/><path d="M14.5 4.5l4 4L10 17H6v-4z"/>',
    pin: '<path d="M12 21v-6"/><path d="M8 3h8l-1 6 3 3v3H6v-3l3-3z"/>',
    chevron: '<path d="M9 6l6 6-6 6"/>',
    external: '<path d="M8 16L16 8M10 8h6v6"/>',
    close: '<path d="M7 7l10 10M17 7L7 17"/>',
    warning: '<path d="M10.94 4.11A2.12 2.12 0 0 1 13.06 4.11L18.3 7.14A2.12 2.12 0 0 1 19.36 8.98L19.36 15.02A2.12 2.12 0 0 1 18.3 16.86L13.06 19.89A2.12 2.12 0 0 1 10.94 19.89L5.7 16.86A2.12 2.12 0 0 1 4.64 15.02L4.64 8.98A2.12 2.12 0 0 1 5.7 7.14Z"/><path d="M12 8v5M12 16.2h.01"/>',
    info: '<path d="M10.94 4.11A2.12 2.12 0 0 1 13.06 4.11L18.3 7.14A2.12 2.12 0 0 1 19.36 8.98L19.36 15.02A2.12 2.12 0 0 1 18.3 16.86L13.06 19.89A2.12 2.12 0 0 1 10.94 19.89L5.7 16.86A2.12 2.12 0 0 1 4.64 15.02L4.64 8.98A2.12 2.12 0 0 1 5.7 7.14Z"/><path d="M12 11v5M12 7.8h.01"/>'
  };
  function Icon(props) {
    var size = props.size || 16;
    var svg = ICONS[props.name] || ICONS.note;
    return h('svg', {
      className: cx('bs-icon', props.className),
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round',
      'aria-hidden': props.label ? undefined : true,
      'aria-label': props.label, role: props.label ? 'img' : undefined,
      dangerouslySetInnerHTML: { __html: svg }
    });
  }
  Icon.names = Object.keys(ICONS);

  /* ---------- Logo ---------- */
  // Outer corners are worn round with clip paths; each rendered mark gets its own ids.
  var MARK = '<defs><clipPath id="@@mu"><path d="M12 15.35A2.6 2.6 0 0 1 13.11 13.22L21.23 7.54A3 3 0 0 1 22.95 7L41.05 7A3 3 0 0 1 42.77 7.54L50.89 13.22A2.6 2.6 0 0 1 52 15.35L52 34.75A2.4 2.4 0 0 1 50.98 36.72L42.62 42.57A2.4 2.4 0 0 1 41.24 43L22.76 43A2.4 2.4 0 0 1 21.38 42.57L13.02 36.72A2.4 2.4 0 0 1 12 34.75Z"/></clipPath><clipPath id="@@ml"><path d="M12 41.57A1.6 1.6 0 0 1 14.52 40.26L22 45.5L42 45.5L49.48 40.26A1.6 1.6 0 0 1 52 41.57L52 48.75A2.4 2.4 0 0 1 50.98 50.72L42.62 56.57A2.4 2.4 0 0 1 41.24 57L22.76 57A2.4 2.4 0 0 1 21.38 56.57L13.02 50.72A2.4 2.4 0 0 1 12 48.75Z"/></clipPath></defs><g clip-path="url(#@@mu)"><path fill="#6b6259" d="M12 14 L22 21 V43 L12 36 Z"/><path fill="#48423b" d="M22 21 H42 V43 H22 Z"/><path fill="#34302b" d="M42 21 L52 14 V36 L42 43 Z"/><path fill="#9a9083" d="M12 14 L22 7 H42 L52 14 L42 21 H22 Z"/><path fill="#887e72" d="M21.64 15.15A1.4 1.4 0 0 1 21.64 12.85L25.64 10.05A1.4 1.4 0 0 1 26.44 9.8L37.56 9.8A1.4 1.4 0 0 1 38.36 10.05L42.36 12.85A1.4 1.4 0 0 1 42.36 15.15L38.36 17.95A1.4 1.4 0 0 1 37.56 18.2L26.44 18.2A1.4 1.4 0 0 1 25.64 17.95Z"/></g><g clip-path="url(#@@ml)"><path fill="#6b6259" d="M12 38.5 L22 45.5 V57.0 L12 50.0 Z"/><path fill="#48423b" d="M22 45.5 H42 V57.0 H22 Z"/><path fill="#34302b" d="M42 45.5 L52 38.5 V50.0 L42 57.0 Z"/></g>';
  var markSeq = 0;
  function Mark(size) {
    var id = 'bs-mk' + (++markSeq) + '-';
    return h('svg', { className: 'bs-logo-mark', width: size, height: size, viewBox: '0 0 64 64', 'aria-hidden': true,
      dangerouslySetInnerHTML: { __html: MARK.replace(/@@/g, id) } });
  }
  function Logo(props) {
    var size = props.size || 32;
    var showWord = props.wordmark !== false;
    return h('span', { className: cx('bs-logo', props.className), role: 'img', 'aria-label': 'Basalt', style: { gap: Math.round(size * 0.18) + 'px' } },
      Mark(size),
      showWord ? h('span', { className: 'bs-logo-word', style: { fontSize: Math.round(size * 0.78) + 'px' } }, 'basalt') : null);
  }

  /* ---------- Button ---------- */
  function Button(props) {
    var variant = props.variant || 'secondary';
    var size = props.size || 'md';
    var other = rest(props, ['variant', 'size', 'icon', 'className', 'children', 'type']);
    return h('button', Object.assign({ type: props.type || 'button' }, other, {
      className: cx('bs-btn', 'bs-btn-' + variant, 'bs-btn-' + size, !props.children && 'bs-btn-icononly', props.className)
    }),
      props.icon ? h(Icon, { name: props.icon, size: size === 'sm' ? 14 : 16 }) : null,
      props.children ? h('span', null, props.children) : null);
  }

  /* ---------- Kbd ---------- */
  function Kbd(props) {
    return h('kbd', { className: cx('bs-kbd', props.className) }, props.children);
  }

  /* ---------- Tag ---------- */
  function Tag(props) {
    var label = String(props.children || '').replace(/^#/, '');
    var inner = h('span', { className: cx('bs-tag', props.active && 'bs-tag-active', props.tone === 'stone' && 'bs-tag-stone') },
      h('span', { className: 'bs-tag-hash', 'aria-hidden': true }, '#'),
      label,
      props.count != null ? h('span', { className: 'bs-tag-count' }, props.count) : null);
    if (props.onClick || props.href) {
      return h(props.href ? 'a' : 'button', {
        className: cx('bs-tag-hit', props.className), href: props.href, onClick: props.onClick,
        type: props.href ? undefined : 'button', 'aria-pressed': props.href ? undefined : !!props.active
      }, inner);
    }
    return h('span', { className: cx('bs-tag-hit', props.className) }, inner);
  }

  /* ---------- Task ---------- */
  function Task(props) {
    var controlled = props.checked != null;
    var st = React.useState(!!props.defaultChecked);
    var checked = controlled ? props.checked : st[0];
    function toggle() {
      if (props.disabled) return;
      if (!controlled) st[1](!checked);
      if (props.onChange) props.onChange(!checked);
    }
    return h('label', { className: cx('bs-task', checked && 'bs-task-done', props.disabled && 'bs-task-disabled', props.className) },
      h('button', { type: 'button', role: 'checkbox', 'aria-checked': checked, disabled: props.disabled, className: 'bs-task-cell', onClick: toggle },
        h('svg', { width: 18, height: 20, viewBox: '0 0 18 20', 'aria-hidden': true },
          h('path', { className: 'bs-task-ring', d: 'M7.81 1.19A2.38 2.38 0 0 1 10.19 1.19L16.04 4.56A2.38 2.38 0 0 1 17.23 6.62L17.23 13.38A2.38 2.38 0 0 1 16.04 15.44L10.19 18.81A2.38 2.38 0 0 1 7.81 18.81L1.96 15.44A2.38 2.38 0 0 1 0.77 13.38L0.77 6.62A2.38 2.38 0 0 1 1.96 4.56Z' }),
          h('path', { className: 'bs-task-hex', d: 'M8.12 3.51A1.75 1.75 0 0 1 9.88 3.51L14.19 5.99A1.75 1.75 0 0 1 15.06 7.51L15.06 12.49A1.75 1.75 0 0 1 14.19 14.01L9.88 16.49A1.75 1.75 0 0 1 8.12 16.49L3.81 14.01A1.75 1.75 0 0 1 2.94 12.49L2.94 7.51A1.75 1.75 0 0 1 3.81 5.99Z' }),
          h('path', { className: 'bs-task-check', d: 'M5.8 10.2l2.2 2.2 4.3-4.6' }))),
      h('span', { className: 'bs-task-text', onClick: toggle }, props.children));
  }

  /* ---------- Wikilink ---------- */
  function Wikilink(props) {
    var kind = props.external ? 'external' : props.unresolved ? 'unresolved' : 'internal';
    return h('a', {
      href: props.href || '#', onClick: props.onClick,
      className: cx('bs-link', 'bs-link-' + kind, props.className),
      title: kind === 'unresolved' ? 'Not written yet — click to create' : undefined
    }, props.children, kind === 'external' ? h(Icon, { name: 'external', size: 12, className: 'bs-link-ext' }) : null);
  }

  /* ---------- Callout ---------- */
  var CALLOUT_ICON = { note: 'note', tip: 'highlight', info: 'info', warning: 'warning' };
  var CALLOUT_TITLE = { note: 'Note', tip: 'Tip', info: 'Info', warning: 'Warning' };
  function Callout(props) {
    var kind = props.kind || 'note';
    return h('aside', { className: cx('bs-callout', 'bs-callout-' + kind, props.className), role: kind === 'warning' ? 'note' : undefined },
      h('div', { className: 'bs-callout-head' },
        h(Icon, { name: CALLOUT_ICON[kind] || 'note', size: 18 }),
        h('span', null, props.title || CALLOUT_TITLE[kind])),
      props.children ? h('div', { className: 'bs-callout-body' }, props.children) : null);
  }

  /* ---------- HexAvatar ---------- */
  function initials(name) {
    var parts = String(name || '?').trim().split(/\s+/);
    return ((parts[0] || '')[0] + ((parts[1] || '')[0] || '')).toUpperCase();
  }
  function HexAvatar(props) {
    var size = props.size || 32;
    var tone = props.tone || 'honey';
    return h('span', {
      className: cx('bs-avatar', 'bs-avatar-' + tone, props.className), role: 'img', 'aria-label': props.name,
      style: { width: size + 'px', height: Math.round(size * 1.1547) + 'px', fontSize: Math.round(size * 0.4) + 'px' }
    }, props.label || initials(props.name));
  }

  /* ---------- SearchField ---------- */
  function SearchField(props) {
    var other = rest(props, ['shortcut', 'className', 'placeholder']);
    return h('label', { className: cx('bs-search', props.className) },
      h(Icon, { name: 'search', size: 16 }),
      h('input', Object.assign({ type: 'search', placeholder: props.placeholder || 'Search this hive', 'aria-label': props.placeholder || 'Search this hive' }, other)),
      props.shortcut === null ? null : h(Kbd, null, props.shortcut || '⌘K'));
  }

  /* ---------- TreeItem ---------- */
  function TreeItem(props) {
    var kind = props.kind || 'note';
    var depth = props.depth || 0;
    return h('div', {
      role: 'treeitem', tabIndex: 0, 'aria-selected': !!props.active, 'aria-expanded': kind === 'folder' ? !!props.open : undefined,
      className: cx('bs-tree', props.active && 'bs-tree-active', props.className),
      style: { paddingLeft: (8 + depth * 16) + 'px' }, onClick: props.onClick
    },
      kind === 'folder'
        ? h('span', { className: cx('bs-tree-caret', props.open && 'bs-tree-caret-open') }, h(Icon, { name: 'chevron', size: 12 }))
        : h('span', { className: 'bs-tree-caret' }),
      h(Icon, { name: props.icon || kind, size: 16 }),
      h('span', { className: 'bs-tree-label' }, props.label),
      props.count != null ? h('span', { className: 'bs-tree-count' }, props.count) : null);
  }

  /* ---------- Tabs ---------- */
  function Tabs(props) {
    var tabs = props.tabs || [];
    return h('div', { role: 'tablist', className: cx('bs-tabs', props.className) },
      tabs.map(function (t) {
        var on = t.id === props.active;
        return h('div', {
          key: t.id, role: 'tab', tabIndex: on ? 0 : -1, 'aria-selected': on,
          className: cx('bs-tab', on && 'bs-tab-active'),
          onClick: props.onSelect ? function () { props.onSelect(t.id); } : undefined
        },
          t.pinned ? h(Icon, { name: 'pin', size: 12, className: 'bs-tab-pin' }) : null,
          h('span', { className: 'bs-tab-title' }, t.title),
          t.dirty ? h('span', { className: 'bs-tab-dirty', 'aria-label': 'Unsaved changes' }) : null,
          h('span', { className: 'bs-tab-close', 'aria-hidden': true }, h(Icon, { name: 'close', size: 12 })));
      }));
  }

  /* ---------- CommandPalette ---------- */
  function CommandPalette(props) {
    var items = props.items || [];
    var active = props.activeIndex || 0;
    return h('div', { className: cx('bs-palette', props.className), role: 'dialog', 'aria-label': 'Command palette' },
      h('div', { className: 'bs-palette-input' },
        h(Icon, { name: 'command', size: 18 }),
        h('input', { value: props.query || '', onChange: props.onQueryChange || function () {}, placeholder: props.placeholder || 'Type a command or a note title', 'aria-label': 'Command' })),
      h('ul', { className: 'bs-palette-list', role: 'listbox' },
        items.map(function (it, i) {
          return h('li', { key: i, role: 'option', 'aria-selected': i === active, className: cx('bs-palette-row', i === active && 'bs-palette-row-active') },
            h(Icon, { name: it.icon || 'note', size: 16 }),
            h('span', { className: 'bs-palette-label' }, it.label),
            it.hint ? h('span', { className: 'bs-palette-hint' }, it.hint) : null,
            it.shortcut ? h(Kbd, null, it.shortcut) : null);
        })),
      h('div', { className: 'bs-palette-foot' },
        h('span', null, h(Kbd, null, '↑↓'), ' move'),
        h('span', null, h(Kbd, null, '↵'), ' open'),
        h('span', null, h(Kbd, null, 'esc'), ' close')));
  }

  /* ---------- Comb ---------- */
  // A flat-top hexagon with worn corners: corner radius = a quarter of the side (the shape tokens' rule).
  function hexPath(cxp, cyp, R) {
    var rr = R * 0.25, t = rr / Math.sqrt(3), v = [], d = '';
    for (var i = 0; i < 6; i++) v.push([cxp + R * Math.cos(Math.PI / 3 * i), cyp + R * Math.sin(Math.PI / 3 * i)]);
    function f(n) { return n.toFixed(2); }
    for (var k = 0; k < 6; k++) {
      var p = v[k], a = v[(k + 5) % 6], b = v[(k + 1) % 6];
      var ax = p[0] + (a[0] - p[0]) / R * t, ay = p[1] + (a[1] - p[1]) / R * t;
      var bx = p[0] + (b[0] - p[0]) / R * t, by = p[1] + (b[1] - p[1]) / R * t;
      d += (k ? 'L' : 'M') + f(ax) + ' ' + f(ay) + 'A' + f(rr) + ' ' + f(rr) + ' 0 0 1 ' + f(bx) + ' ' + f(by);
    }
    return d + 'Z';
  }
  function Comb(props) {
    var cells = props.cells || [];
    var s = props.cellSize || 34;
    var gap = 2;
    var SQ3 = Math.sqrt(3);
    var pos = cells.map(function (c) { return { x: s * 1.5 * c.q, y: s * SQ3 * (c.r + c.q / 2), c: c }; });
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pos.forEach(function (p) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); });
    if (!pos.length) { minX = minY = maxX = maxY = 0; }
    var pad = 4;
    var w = maxX - minX + 2 * s + 2 * pad, ht = maxY - minY + SQ3 * s + 2 * pad;
    var ox = -minX + s + pad, oy = -minY + SQ3 * s / 2 + pad;
    return h('svg', { className: cx('bs-comb', props.className), viewBox: '0 0 ' + w.toFixed(1) + ' ' + ht.toFixed(1), width: w, height: ht, role: 'img', 'aria-label': props.label || 'Comb view of linked notes' },
      pos.map(function (p, i) {
        var c = p.c, wgt = c.weight || 0;
        var cls = cx('bs-comb-cell', 'bs-comb-w' + wgt, c.active && 'bs-comb-active');
        return h('g', { key: i, className: cls, onClick: c.onClick },
          h('title', null, c.title || c.label || ''),
          h('path', { d: hexPath(p.x + ox, p.y + oy, s - gap) }),
          c.label ? h('text', { x: p.x + ox, y: p.y + oy, textAnchor: 'middle', dominantBaseline: 'central' }, c.label) : null);
      }));
  }

  /* ---------- EmptyState ---------- */
  var CAUSEWAY = '<defs><clipPath id="@@au"><path d="M8 35.35A2.6 2.6 0 0 1 9.11 33.22L17.23 27.54A3 3 0 0 1 18.95 27L37.05 27A3 3 0 0 1 38.77 27.54L46.89 33.22A2.6 2.6 0 0 1 48 35.35L48 60.75A2.4 2.4 0 0 1 46.98 62.72L38.62 68.57A2.4 2.4 0 0 1 37.24 69L18.76 69A2.4 2.4 0 0 1 17.38 68.57L9.02 62.72A2.4 2.4 0 0 1 8 60.75Z"/></clipPath><clipPath id="@@bu"><path d="M72 45.35A2.6 2.6 0 0 1 73.11 43.22L81.23 37.54A3 3 0 0 1 82.95 37L101.05 37A3 3 0 0 1 102.77 37.54L110.89 43.22A2.6 2.6 0 0 1 112 45.35L112 64.75A2.4 2.4 0 0 1 110.98 66.72L102.62 72.57A2.4 2.4 0 0 1 101.24 73L82.76 73A2.4 2.4 0 0 1 81.38 72.57L73.02 66.72A2.4 2.4 0 0 1 72 64.75Z"/></clipPath><clipPath id="@@cu"><path d="M40 19.35A2.6 2.6 0 0 1 41.11 17.22L49.23 11.54A3 3 0 0 1 50.95 11L69.05 11A3 3 0 0 1 70.77 11.54L78.89 17.22A2.6 2.6 0 0 1 80 19.35L80 40.75A2.4 2.4 0 0 1 78.98 42.72L70.62 48.57A2.4 2.4 0 0 1 69.24 49L50.76 49A2.4 2.4 0 0 1 49.38 48.57L41.02 42.72A2.4 2.4 0 0 1 40 40.75Z"/></clipPath><clipPath id="@@cl"><path d="M40 47.57A1.6 1.6 0 0 1 42.52 46.26L50 51.5L70 51.5L77.48 46.26A1.6 1.6 0 0 1 80 47.57L80 66.75A2.4 2.4 0 0 1 78.98 68.72L70.62 74.57A2.4 2.4 0 0 1 69.24 75L50.76 75A2.4 2.4 0 0 1 49.38 74.57L41.02 68.72A2.4 2.4 0 0 1 40 66.75Z"/></clipPath></defs><g clip-path="url(#@@au)"><path fill="#6b6259" d="M8 34 L18 41 V69 L8 62 Z"/><path fill="#48423b" d="M18 41 H38 V69 H18 Z"/><path fill="#34302b" d="M38 41 L48 34 V62 L38 69 Z"/><path fill="#7d7468" d="M8 34 L18 27 H38 L48 34 L38 41 H18 Z"/></g><g clip-path="url(#@@bu)"><path fill="#6b6259" d="M72 44 L82 51 V73 L72 66 Z"/><path fill="#48423b" d="M82 51 H102 V73 H82 Z"/><path fill="#34302b" d="M102 51 L112 44 V66 L102 73 Z"/><path fill="#7d7468" d="M72 44 L82 37 H102 L112 44 L102 51 H82 Z"/></g><g clip-path="url(#@@cu)"><path fill="#6b6259" d="M40 18 L50 25 V49 L40 42 Z"/><path fill="#48423b" d="M50 25 H70 V49 H50 Z"/><path fill="#34302b" d="M70 25 L80 18 V42 L70 49 Z"/><path fill="#9a9083" d="M40 18 L50 11 H70 L80 18 L70 25 H50 Z"/><path fill="#887e72" d="M49.64 19.15A1.4 1.4 0 0 1 49.64 16.85L53.64 14.05A1.4 1.4 0 0 1 54.44 13.8L65.56 13.8A1.4 1.4 0 0 1 66.36 14.05L70.36 16.85A1.4 1.4 0 0 1 70.36 19.15L66.36 21.95A1.4 1.4 0 0 1 65.56 22.2L54.44 22.2A1.4 1.4 0 0 1 53.64 21.95Z"/></g><g clip-path="url(#@@cl)"><path fill="#6b6259" d="M40 44.5 L50 51.5 V75.0 L40 68.0 Z"/><path fill="#48423b" d="M50 51.5 H70 V75.0 H50 Z"/><path fill="#34302b" d="M70 51.5 L80 44.5 V68.0 L70 75.0 Z"/></g>';

  // Deterministic honeycomb: an oval clearing for the content, cells growing denser toward the edges. No gradients, just fewer cells.
  function combPattern(w, ht, r) {
    var cells = [], dx = 1.5 * r, dy = Math.sqrt(3) * r, cxp = w / 2, cyp = ht / 2;
    for (var c = -1; c * dx < w + r; c++) {
      for (var row = -1; row * dy < ht + r; row++) {
        var x = c * dx, y = row * dy + (c % 2 ? dy / 2 : 0);
        var ex = (x - cxp) / (w * 0.33), ey = (y - cyp) / (ht * 0.42);
        var e = Math.sqrt(ex * ex + ey * ey);
        var n = Math.abs(Math.sin(c * 12.9898 + row * 78.233) * 43758.5453) % 1;
        if (e < 1 || n > (e - 1) * 2.4) continue;
        cells.push(h('path', { key: c + ':' + row, className: n < 0.1 ? 'bs-empty-cell-accent' : 'bs-empty-cell', d: hexPath(x, y, r - 1.5) }));
      }
    }
    return cells;
  }
  function EmptyState(props) {
    var compact = !!props.compact;
    var art = props.illustration === 'causeway'
      ? h('svg', { className: 'bs-empty-art', width: 120, height: 80, viewBox: '0 0 120 80', 'aria-hidden': true, dangerouslySetInnerHTML: { __html: CAUSEWAY.replace(/@@/g, 'bs-cw' + (++markSeq) + '-') } })
      : h('span', { className: 'bs-empty-well' }, h(Icon, { name: props.icon || 'note', size: compact ? 18 : 24 }));
    var W = 640, H = 320;
    return h('section', { className: cx('bs-empty', compact && 'bs-empty-compact', props.className) },
      !compact && props.pattern !== false
        ? h('svg', { className: 'bs-empty-pattern', viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'xMidYMid slice', 'aria-hidden': true }, combPattern(W, H, 22))
        : null,
      h('div', { className: 'bs-empty-body' },
        art,
        h('h2', { className: 'bs-empty-title' }, props.title),
        props.children ? h('div', { className: 'bs-empty-text' }, props.children) : null,
        props.actions ? h('div', { className: 'bs-empty-actions' }, props.actions) : null));
  }

  /* ---------- HoverPreview ---------- */
  function HoverPreview(props) {
    var unresolved = !!props.unresolved;
    var lines = props.maxLines || 6;
    return h('div', { className: cx('bs-hover', unresolved && 'bs-hover-unresolved', props.className), role: 'tooltip', style: props.style },
      h('div', { className: 'bs-hover-head' },
        h('span', { className: 'bs-hover-well' }, h(Icon, { name: unresolved ? 'new-note' : 'note', size: 14 })),
        h('div', { className: 'bs-hover-titles' },
          h('div', { className: 'bs-hover-title' }, props.title),
          props.path ? h('div', { className: 'bs-hover-path' }, props.path) : null),
        !unresolved && props.onOpen ? h(Button, { variant: 'quiet', size: 'sm', icon: 'external', 'aria-label': 'Open in new tab', onClick: props.onOpen }) : null),
      unresolved
        ? h('div', { className: 'bs-hover-body' },
            h('p', { className: 'bs-hover-empty' }, 'Not written yet. ', props.backlinks ? props.backlinks + (props.backlinks === 1 ? ' note links' : ' notes link') + ' here already.' : ''),
            h(Button, { variant: 'primary', size: 'sm', icon: 'new-note', onClick: props.onCreate }, 'Create note'))
        : h('div', { className: 'bs-hover-body' },
            props.heading ? h('div', { className: 'bs-hover-heading' }, props.heading) : null,
            h('div', { className: 'bs-hover-excerpt', style: { WebkitLineClamp: lines } }, props.children)),
      !unresolved && (props.tags || props.meta || props.backlinks != null)
        ? h('div', { className: 'bs-hover-foot' },
            (props.tags || []).map(function (t) { return h(Tag, { key: t }, t); }),
            h('span', { className: 'bs-hover-meta' },
              [props.meta, props.backlinks != null ? props.backlinks + ' backlinks' : null].filter(Boolean).join(' · ')))
        : null);
  }

  /* ---------- Toggle ---------- */
  function Toggle(props) {
    var controlled = props.checked != null;
    var st = React.useState(!!props.defaultChecked);
    var on = controlled ? props.checked : st[0];
    function flip() {
      if (props.disabled) return;
      if (!controlled) st[1](!on);
      if (props.onChange) props.onChange(!on);
    }
    return h('button', {
      type: 'button', role: 'switch', 'aria-checked': on, 'aria-label': props.label, 'aria-labelledby': props['aria-labelledby'],
      id: props.id, disabled: props.disabled, onClick: flip,
      className: cx('bs-toggle', on && 'bs-toggle-on', props.className)
    }, h('span', { className: 'bs-toggle-track' }, h('span', { className: 'bs-toggle-thumb' })));
  }

  /* ---------- Select ---------- */
  function Select(props) {
    var other = rest(props, ['options', 'className']);
    return h('span', { className: cx('bs-select', props.className) },
      h('select', other, (props.options || []).map(function (o) {
        var opt = typeof o === 'string' ? { value: o, label: o } : o;
        return h('option', { key: opt.value, value: opt.value }, opt.label);
      })),
      h(Icon, { name: 'chevron', size: 14, className: 'bs-select-caret' }));
  }

  /* ---------- SettingsGroup / SettingRow ---------- */
  function SettingsGroup(props) {
    return h('section', { className: cx('bs-settings', props.className) },
      h('div', { className: 'bs-settings-grid' },
        h('header', { className: 'bs-settings-head' },
          props.title ? h('h3', { className: 'bs-settings-title' }, props.title) : null,
          props.description ? h('p', { className: 'bs-settings-desc' }, props.description) : null),
        h('div', { className: 'bs-settings-rows' }, props.children)));
  }
  var rowSeq = 0;
  function SettingRow(props) {
    var idRef = React.useRef(null);
    if (!idRef.current) idRef.current = 'bs-setting-' + (++rowSeq);
    var labelId = idRef.current + '-label';
    var control = props.children;
    // Give a single control element its accessible name from the row label, unless it already has one.
    if (React.isValidElement(control) && !control.props['aria-label'] && !control.props['aria-labelledby']) {
      control = React.cloneElement(control, { 'aria-labelledby': labelId });
    }
    return h('div', { className: cx('bs-setting', props.tone === 'danger' && 'bs-setting-danger', props.disabled && 'bs-setting-disabled', props.className) },
      h('div', { className: 'bs-setting-text' },
        h('div', { className: 'bs-setting-label', id: labelId },
          props.label,
          props.badge ? h(Tag, { tone: 'stone' }, props.badge) : null),
        props.description ? h('div', { className: 'bs-setting-desc' }, props.description) : null),
      h('div', { className: 'bs-setting-control' }, control));
  }

  /* ---------- Toast ---------- */
  var TOAST_ICON = { neutral: 'note', success: 'task', danger: 'warning', progress: 'info' };
  function Toast(props) {
    var tone = props.tone || 'neutral';
    var cells = 10;
    var filled = props.progress != null ? Math.round(Math.max(0, Math.min(1, props.progress)) * cells) : 0;
    return h('div', {
      className: cx('bs-toast', 'bs-toast-' + tone, props.className),
      role: tone === 'danger' ? 'alert' : 'status', 'aria-live': tone === 'danger' ? 'assertive' : 'polite'
    },
      h('span', { className: 'bs-toast-well' }, h(Icon, { name: props.icon || TOAST_ICON[tone] || 'note', size: 16 })),
      h('div', { className: 'bs-toast-text' },
        h('div', { className: 'bs-toast-title' }, props.title),
        props.children ? h('div', { className: 'bs-toast-desc' }, props.children) : null,
        props.progress != null
          ? h('div', { className: 'bs-toast-cells', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(props.progress * 100) },
              Array.apply(null, Array(cells)).map(function (_, i) { return h('span', { key: i, className: cx('bs-toast-cell', i < filled && 'bs-toast-cell-on') }); }))
          : null),
      props.action ? h(Button, { variant: 'quiet', size: 'sm', className: 'bs-toast-action', onClick: props.action.onClick }, props.action.label) : null,
      props.onClose ? h(Button, { variant: 'quiet', size: 'sm', icon: 'close', 'aria-label': 'Dismiss', className: 'bs-toast-close', onClick: props.onClose }) : null);
  }
  function ToastStack(props) {
    return h('div', { className: cx('bs-toasts', props.className), 'aria-label': 'Notifications' }, props.children);
  }

  var api = { Logo: Logo, Icon: Icon, Button: Button, Kbd: Kbd, Tag: Tag, Task: Task, Wikilink: Wikilink, Callout: Callout, HexAvatar: HexAvatar, SearchField: SearchField, TreeItem: TreeItem, Tabs: Tabs, CommandPalette: CommandPalette, Comb: Comb, EmptyState: EmptyState, HoverPreview: HoverPreview, SettingsGroup: SettingsGroup, SettingRow: SettingRow, Toggle: Toggle, Select: Select, Toast: Toast, ToastStack: ToastStack };
  window.Basalt = Object.assign(window.Basalt || {}, api);
})();
