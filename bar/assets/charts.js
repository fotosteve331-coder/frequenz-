/* Kleine SVG-Diagramme mit Touch-Tooltip und Tabellenansicht. */
window.Charts = (function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  const div = (cls, parent, text) => {
    const e = document.createElement('div');
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    parent.appendChild(e);
    return e;
  };

  function niceMax(v) {
    if (!(v > 0)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 2, 4, 5, 10]) if (v <= m * p) return m * p;
    return 10 * p;
  }

  /* Rahmen mit Umschalter Diagramm/Tabelle; draw(plot, breite, höhe) */
  function frame(host, head, rows, draw) {
    host.textContent = '';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'btn small';
    toggle.textContent = 'Tabelle';
    host.appendChild(toggle);
    const plot = div('plot', host);
    const tableBox = div('chart-table', host);
    tableBox.hidden = true;
    const table = document.createElement('table');
    [head, ...rows].forEach((r, i) => {
      const tr = table.insertRow();
      r.forEach(c => {
        const cell = document.createElement(i ? 'td' : 'th');
        cell.textContent = c;
        tr.appendChild(cell);
      });
    });
    tableBox.appendChild(table);
    toggle.onclick = () => {
      tableBox.hidden = !tableBox.hidden;
      plot.hidden = !tableBox.hidden;
      toggle.textContent = tableBox.hidden ? 'Tabelle' : 'Diagramm';
    };
    let width = 0;
    const render = () => {
      if (!plot.clientWidth || plot.clientWidth === width) return;
      width = plot.clientWidth;
      plot.textContent = '';
      draw(plot, width, plot.clientHeight || 240);
    };
    new ResizeObserver(render).observe(plot);
    render();
  }

  function axes(plot, w, h, max, fmt) {
    const svg = svgEl('svg', { width: w, height: h, viewBox: `0 0 ${w} ${h}`, role: 'img' }, plot);
    const box = { l: 56, r: 12, t: 12, b: 26 };
    const y = v => h - box.b - v / max * (h - box.t - box.b);
    for (let i = 0; i <= 4; i++) {
      const v = max * i / 4;
      svgEl('line', { x1: box.l, x2: w - box.r, y1: y(v), y2: y(v), class: 'grid' }, svg);
      svgEl('text', { x: box.l - 6, y: y(v) + 4, class: 'axis', 'text-anchor': 'end' }, svg).textContent = fmt(v);
    }
    return { svg, box, y };
  }

  function hover(svg, plot, w, box, h, pick) {
    const cross = svgEl('line', { y1: box.t, y2: h - box.b, class: 'cross', visibility: 'hidden' }, svg);
    const tip = div('tip', plot);
    tip.hidden = true;
    const show = ev => {
      const x = ev.clientX - svg.getBoundingClientRect().left;
      const hit = pick(x);
      if (!hit) return;
      cross.setAttribute('x1', hit.x);
      cross.setAttribute('x2', hit.x);
      cross.setAttribute('visibility', 'visible');
      tip.hidden = false;
      tip.textContent = hit.text;
      tip.style.left = Math.max(0, Math.min(w - tip.offsetWidth, hit.x - tip.offsetWidth / 2)) + 'px';
    };
    svg.addEventListener('pointerdown', show);
    svg.addEventListener('pointermove', show);
  }

  /* data: [{label, full, value}] */
  function bars(host, data, fmt, head) {
    frame(host, head, data.map(d => [d.full, fmt(d.value)]), (plot, w, h) => {
      const max = niceMax(Math.max(0, ...data.map(d => d.value)));
      const { svg, box, y } = axes(plot, w, h, max, v => fmt(v, true));
      const step = (w - box.l - box.r) / data.length;
      const bw = Math.max(1, Math.min(28, step - 2));
      const every = Math.ceil(data.length / Math.max(1, Math.floor((w - box.l) / 52)));
      data.forEach((d, i) => {
        const cx = box.l + step * i + step / 2;
        if (d.value > 0) svgEl('rect', { x: cx - bw / 2, y: y(d.value), width: bw, height: y(0) - y(d.value), rx: Math.min(3, bw / 2), class: 'series-fill' }, svg);
        if (i % every === 0) svgEl('text', { x: cx, y: h - 8, class: 'axis', 'text-anchor': 'middle' }, svg).textContent = d.label;
      });
      hover(svg, plot, w, box, h, x => {
        const i = Math.max(0, Math.min(data.length - 1, Math.floor((x - box.l) / step)));
        return { x: box.l + step * i + step / 2, text: `${data[i].full}: ${fmt(data[i].value)}` };
      });
    });
  }

  /* points: [{t, v}], marks: [{t, text}], threshold: Zahl */
  function line(host, points, marks, threshold, fmt, time) {
    const rows = points.filter((p, i) => i === 0 || i === points.length - 1 || Math.round(p.t / 60000) % 30 === 0)
      .map(p => [time(p.t), fmt(p.v)]);
    frame(host, ['Zeit', 'Promille'], rows, (plot, w, h) => {
      const max = niceMax(Math.max(threshold * 1.15, ...points.map(p => p.v)));
      const { svg, box, y } = axes(plot, w, h, max, v => String(Math.round(v * 100) / 100).replace('.', ','));
      const t0 = points[0].t, t1 = Math.max(points[points.length - 1].t, t0 + 3600000);
      const x = t => box.l + (t - t0) / (t1 - t0) * (w - box.l - box.r);
      const count = Math.max(2, Math.floor((w - box.l) / 90));
      for (let i = 0; i <= count; i++) {
        const t = t0 + (t1 - t0) * i / count;
        svgEl('text', { x: x(t), y: h - 8, class: 'axis', 'text-anchor': i === 0 ? 'start' : i === count ? 'end' : 'middle' }, svg).textContent = time(t);
      }
      svgEl('line', { x1: box.l, x2: w - box.r, y1: y(threshold), y2: y(threshold), class: 'threshold' }, svg);
      svgEl('text', { x: w - box.r, y: y(threshold) - 5, class: 'axis', 'text-anchor': 'end' }, svg).textContent = 'Schwelle ' + fmt(threshold);
      svgEl('path', { d: points.map((p, i) => (i ? 'L' : 'M') + x(p.t).toFixed(1) + ' ' + y(p.v).toFixed(1)).join(''), class: 'series-line' }, svg);
      marks.forEach(m => {
        if (m.t >= t0 && m.t <= t1) svgEl('line', { x1: x(m.t), x2: x(m.t), y1: y(0), y2: y(0) - 10, class: 'mark' }, svg);
      });
      hover(svg, plot, w, box, h, px => {
        let best = points[0];
        for (const p of points) if (Math.abs(x(p.t) - px) < Math.abs(x(best.t) - px)) best = p;
        const near = marks.filter(m => Math.abs(x(m.t) - px) < 14).map(m => m.text);
        return { x: x(best.t), text: `${time(best.t)}: ${fmt(best.v)}${near.length ? ' · ' + near.join(', ') : ''}` };
      });
    });
  }

  return { bars, line };
})();
