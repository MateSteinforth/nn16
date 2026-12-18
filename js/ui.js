// Rotary encoder control: drag vertically, scroll, arrow keys, double-click to reset.

export function setupKnob(root, { min, max, step = 0.01, value, def, format, onChange }) {
  const knob = root.querySelector('.enc-knob');
  const out = root.querySelector('.enc-val');
  const label = root.querySelector('.enc-label').textContent;
  let v = value;

  knob.tabIndex = 0;
  knob.setAttribute('role', 'slider');
  knob.setAttribute('aria-label', label);
  knob.setAttribute('aria-valuemin', min);
  knob.setAttribute('aria-valuemax', max);

  const render = () => {
    const n = (v - min) / (max - min);
    knob.style.setProperty('--rot', `${-135 + 270 * n}deg`);
    knob.setAttribute('aria-valuenow', v);
    knob.setAttribute('aria-valuetext', format(v));
    out.textContent = format(v);
  };

  const set = (x, emit = true) => {
    x = Math.min(max, Math.max(min, Math.round(x / step) * step));
    x = +x.toFixed(4);
    if (x === v) return;
    v = x;
    render();
    if (emit) onChange(v);
  };

  let dragY = null, startV = 0;
  knob.addEventListener('pointerdown', (e) => {
    knob.setPointerCapture(e.pointerId);
    dragY = e.clientY; startV = v;
    knob.focus();
    e.preventDefault();
  });
  knob.addEventListener('pointermove', (e) => {
    if (dragY === null) return;
    const px = e.shiftKey ? 800 : 200;
    set(startV + ((dragY - e.clientY) / px) * (max - min));
  });
  const end = () => { dragY = null; };
  knob.addEventListener('pointerup', end);
  knob.addEventListener('pointercancel', end);
  knob.addEventListener('wheel', (e) => {
    e.preventDefault();
    set(v - Math.sign(e.deltaY) * Math.max(step, (max - min) / 50));
  }, { passive: false });
  knob.addEventListener('keydown', (e) => {
    const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    set(v + d * Math.max(step, (max - min) / 50));
  });
  knob.addEventListener('dblclick', () => set(def));

  render();
  return { set: (x) => set(x, false), get: () => v };
}
