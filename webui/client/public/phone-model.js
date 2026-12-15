// Orthographic preview of the sample vessels. The CPU depth buffer keeps the
// offline demo usable without WebGL, including six side-by-side previews.
const sampleScene = (() => {
  const rad = Math.PI / 180,
    round = (n) => +n.toFixed(2);
  const fresh = () => ({
    x: 0,
    y: 0,
    rx: 0,
    ry: 0,
    rz: 0,
    sx: 100,
    sy: 100,
    sz: 100,
    linked: true,
    cut: null,
    keep: 'Both',
  });
  const cache = new Map();
  function mesh(id) {
    if (cache.has(id)) return cache.get(id);
    const [, diameter, height] = models[id],
      columns = 144,
      layers = 52;
    const vertices = [],
      faces = [];
    let widest = 0;
    for (let j = 0; j <= layers; j++) {
      const t = j / layers;
      const radius = [
        0.66 + 0.34 * Math.sin(1.42 * Math.PI * t + 0.12) - 0.13 * t + 0.14 * t ** 6,
        0.36 + 0.64 * t ** 0.47,
        0.78 + 0.22 * t,
        0.67 + 0.26 * Math.cos((t - 0.35) * Math.PI * 1.6),
        0.83 + 0.17 * t,
        0.99,
      ][id];
      const phase = t * [1.2, 0.3, 0.04, -1.15, -0.5, 0.07][id];
      for (let i = 0; i < columns; i++) {
        const a = (2 * Math.PI * i) / columns;
        const r = radius * (1 + 0.058 * Math.cos((a - phase) * [16, 24, 28, 12, 26, 20][id]));
        widest = Math.max(widest, r);
        vertices.push([r * Math.cos(a), r * Math.sin(a), height * (t - 0.5)]);
        const k = j * columns + i,
          l = j * columns + ((i + 1) % columns);
        if (j) faces.push([k - columns, l - columns, k], [k, l - columns, l]);
        else faces.push([(layers + 1) * columns, l, k]);
      }
    }
    vertices.push([0, 0, -height / 2]);
    for (const p of vertices) {
      p[0] *= diameter / (2 * widest);
      p[1] *= diameter / (2 * widest);
    }
    const data = { vertices, faces };
    cache.set(id, data);
    return data;
  }
  // Scale in model space, then rotate around X, Y and Z. Drop onto the bed.
  const transformed = new WeakMap();
  function geometry(id, m) {
    const key = [id, m.sx, m.sy, m.sz, m.rx, m.ry, m.rz].join();
    if (transformed.get(m)?.key === key) return transformed.get(m);
    const { vertices, faces } = mesh(id);
    const [a, b, c] = [m.rx * rad, m.ry * rad, m.rz * rad];
    const [ca, cb, cc] = [Math.cos(a), Math.cos(b), Math.cos(c)],
      [sa, sb, sc] = [Math.sin(a), Math.sin(b), Math.sin(c)];
    let low = Infinity,
      high = -Infinity,
      left = Infinity,
      right = -Infinity,
      front = Infinity,
      back = -Infinity;
    const points = vertices.map(([x, y, z]) => {
      x *= m.sx / 100;
      y *= m.sy / 100;
      z *= m.sz / 100;
      const v = y * ca - z * sa,
        w = z * ca + y * sa,
        u = x * cb + w * sb;
      z = w * cb - x * sb;
      x = u * cc - v * sc;
      y = u * sc + v * cc;
      low = Math.min(low, z);
      high = Math.max(high, z);
      left = Math.min(left, x);
      right = Math.max(right, x);
      front = Math.min(front, y);
      back = Math.max(back, y);
      return [x, y, z];
    });
    for (const p of points) p[2] -= low;
    const data = {
      key,
      points,
      faces,
      height: round(high - low),
      width: round(right - left),
      depth: round(back - front),
    };
    transformed.set(m, data);
    return data;
  }
  function sizes(id, m) {
    const { width, depth, height } = geometry(id, m);
    const split = m.cut !== null;
    const lower = split ? m.cut : height,
      upper = height - lower;
    const both = split && m.keep === 'Both';
    const h = both ? Math.max(upper, lower) : m.keep === 'Upper' && split ? upper : lower;
    return { width: both ? 2 * width + 6 : width, depth, height: round(h), fraction: both ? 1 : h / height };
  }
  const newCamera = (center = false) => ({
    center,
    frame: null,
    panX: 0,
    panY: 0,
    zoom: 1,
    yaw: 0,
    pitch: Math.asin(0.38),
  });
  const view = new WeakMap();
  function draw(canvas, state, ctx, w, h, d) {
    const id = +canvas.dataset.id,
      mini = canvas.hasAttribute('data-mini'),
      editing = !mini && state.screen === 'object';
    const m = editing ? state.draft : state.parts[id % 3];
    const { points, faces, height, width, depth } = geometry(id, m);
    const cutting = editing && state.tool === 'Cut',
      split = m.cut !== null && !cutting;
    const both = split && m.keep === 'Both';
    const size = sizes(id, m),
      top = cutting ? height : size.height;
    // Frame once per plate. Object transforms must never refit the camera.
    // Thumbnails always fit independently and never modify the live view.
    const camera = mini ? newCamera() : state.cameras[id % 3];
    const span = Math.max(width, depth) * (both ? 2 : 1);
    const frame = (camera.frame ??= {
      span,
      height: top,
      x: camera.center ? m.x : 0,
      y: camera.center ? m.y : 0,
    });
    const angle = camera.yaw - 0.43,
      cs = Math.cos(angle),
      sn = Math.sin(angle);
    const tilt = Math.sin(camera.pitch),
      up = Math.cos(camera.pitch);
    const k =
      Math.min(
        (w * 0.88) / frame.span,
        (h * 0.9) / (frame.height + frame.span * 0.38),
        mini ? Infinity : Math.min(w, h) / 178,
      ) * camera.zoom;
    const cx = w * (0.5 + camera.panX) - k * (frame.x * cs + frame.y * sn);
    const cy =
      h * (0.5 + camera.panY) + k * (frame.height * up * 0.47 - (frame.x * sn - frame.y * cs) * tilt);
    const plate = state.printer === 1 ? 180 : 256;
    const hits = editing ? new Int32Array(canvas.width * canvas.height) : null;
    const projection = {
      cs,
      sn,
      k,
      tilt,
      up,
      hits,
      w,
      h,
      top,
      span,
      x: cx + k * (m.x * cs + m.y * sn),
      y: cy + k * ((m.x * sn - m.y * cs) * tilt - (top / 2) * up),
    };
    view.set(canvas, projection);
    if (!mini) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(k, k * tilt);
      ctx.rotate(angle);
      const b = plate / 2;
      ctx.fillStyle = '#353f46';
      ctx.fillRect(-b, -b, plate, plate);
      ctx.strokeStyle = '#657077';
      ctx.lineWidth = 0.85 / k;
      ctx.beginPath();
      for (let i = -b; i <= b; i += plate / 20) {
        ctx.moveTo(-b, i);
        ctx.lineTo(b, i);
        ctx.moveTo(i, -b);
        ctx.lineTo(i, b);
      }
      ctx.stroke();
      ctx.strokeStyle = '#a5afb3';
      ctx.lineWidth = 2 / k;
      ctx.strokeRect(-b, -b, plate, plate);
      ctx.restore();
    }
    const W = canvas.width,
      H = canvas.height,
      buffer = ctx.getImageData(0, 0, W, H),
      pixels = buffer.data;
    const zbuffer = new Float32Array(W * H).fill(-Infinity);
    const preview = state.screen === 'review' && !mini;
    const cap = preview ? (top * state.layer) / 100 : Infinity;
    const base = [
      [255, 125, 66],
      [39, 224, 190],
      [73, 127, 244],
      [235, 70, 168],
    ][state.filament];
    const segment = split && m.keep === 'Upper' ? 'Upper' : 'Lower';
    for (const part of both ? ['Lower', 'Upper'] : [segment]) {
      const upper = part === 'Upper',
        offset = upper ? m.cut : 0;
      const tx = mini ? 0 : m.x,
        ty = mini ? 0 : -m.y;
      const shift = both ? ((upper ? 1 : -1) * (width + 6)) / 2 : 0;
      const projected = points.map(([x, y, z]) => {
        x += tx + shift;
        y += ty;
        const along = x * sn + y * cs;
        return [
          (cx + k * (x * cs - y * sn)) * d,
          (cy + k * (along * tilt - (z - offset) * up)) * d,
          along * up + (z - offset) * tilt,
          z,
        ];
      });
      for (let face = 0; face < faces.length; face++) {
        const [ia, ib, ic] = faces[face];
        const a = projected[ia],
          b = projected[ib],
          c = projected[ic];
        const dx = b[0] - a[0],
          dy = b[1] - a[1],
          ex = c[0] - a[0],
          ey = c[1] - a[1];
        const det = dx * ey - dy * ex;
        if (Math.abs(det) < 0.00001) continue;
        const dz = (b[2] - a[2]) * k * d,
          ez = (c[2] - a[2]) * k * d;
        const nx = dy * ez - dz * ey,
          ny = dz * ex - dx * ez;
        const normal = Math.hypot(nx, ny, det);
        const light =
          det > 0 ? 0.38 + 0.82 * Math.max(0, (-0.48 * nx - 0.52 * ny + 0.7 * det) / normal) : 0.28;
        const left = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0]))),
          right = Math.min(W - 1, Math.max(a[0], b[0], c[0]));
        const bottom = Math.min(H - 1, Math.max(a[1], b[1], c[1]));
        for (let y = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1]))); y <= bottom; y++) {
          for (let x = left; x <= right; x++) {
            const u = ((x - a[0]) * ey - (y - a[1]) * ex) / det,
              v = (dx * (y - a[1]) - dy * (x - a[0])) / det;
            if (u < -0.00001 || v < -0.00001 || u + v > 1.00001) continue;
            const i = y * W + x,
              z = a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]);
            if (z <= zbuffer[i]) continue;
            const level = a[3] + u * (b[3] - a[3]) + v * (c[3] - a[3]);
            if (level - offset > cap || (split && (upper ? level < m.cut : level > m.cut))) continue;
            zbuffer[i] = z;
            if (hits) hits[i] = face + 1;
            const color = cutting
              ? level >= m.cut
                ? [5, 223, 220]
                : [235, 103, 213]
              : preview && state.speed
                ? speedColors[Math.floor((level * 5) / height) % 5]
                : base;
            const edge = (cutting && Math.abs(level - m.cut) * k < 0.9) || height - level < 0.45 / k;
            for (let l = 0; l < 3; l++) pixels[4 * i + l] = edge ? 240 : color[l] * light;
            pixels[4 * i + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(buffer, 0, 0);
    if (cutting) {
      ctx.save();
      ctx.translate(cx + k * (m.x * cs + m.y * sn), cy + k * ((m.x * sn - m.y * cs) * tilt - m.cut * up));
      ctx.scale(1, tilt);
      ctx.rotate(angle);
      const r = k * Math.max(width, depth) * 0.63;
      ctx.fillStyle = '#b9e8ff40';
      ctx.fillRect(-r, -r, r * 2, r * 2);
      ctx.strokeStyle = '#e2f5ff';
      ctx.strokeRect(-r, -r, r * 2, r * 2);
      ctx.restore();
    }
    if (editing && !state.panMode && state.tool !== 'Lay flat')
      Object.assign(projection, gizmos(canvas, ctx, state, projection));
  }
  // Gizmos share the mesh projection. Draw guides in CSS pixels and position
  // larger DOM targets over their ends so touch and keyboard use the same axes.
  function gizmos(canvas, ctx, state, projection) {
    const { w, h, x, y, k, cs, sn, up, tilt, top, span } = projection;
    const tool = state.tool,
      m = state.draft;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
    const radius = clamp(
      Math.min(x, w - x, y, h - y) - 28,
      44,
      Math.min(146, Math.max(90, top * k * 0.55, span * k * 0.62)),
    );
    const anchors = {};
    const rings = [];
    const colors = { x: '#ff7069', y: '#86e581', z: '#68afff', cut: '#68afff' };
    const axes = { x: [cs, tilt * sn], y: [sn, -tilt * cs], z: [0, -up] };
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    function stroke(color, width = 3) {
      ctx.strokeStyle = '#1518239c';
      ctx.lineWidth = width + 2;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    function line(a, b, color) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(a, b);
      stroke(color);
    }
    function handle(axis, px, py, extra = {}) {
      const el = canvas.parentElement.querySelector('[data-handle="' + axis + '"]');
      const hx = clamp(px, 24, w - 24),
        hy = clamp(py, 24, h - 24);
      el.hidden = x < 0 || x > w || y < 0 || y > h;
      el.style.left = hx + 'px';
      el.style.top = hy + 'px';
      el.style.setProperty('--axis', colors[axis]);
      anchors[axis] = { axis, x: hx, y: hy, ...extra };
    }
    if (tool === 'Cut') {
      const plane = y + (top / 2 - m.cut) * k * up;
      const hx = x + (x > w / 2 ? -1 : 1) * Math.min(span * k * 0.58, w * 0.32);
      handle('cut', hx, plane);
      const p = anchors.cut;
      ctx.beginPath();
      ctx.moveTo(x, plane);
      ctx.lineTo(p.x, p.y);
      ctx.setLineDash([4, 4]);
      stroke('#ffffff', 1.5);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(p.x, y - (top * k * up) / 2);
      ctx.lineTo(p.x, y + (top * k * up) / 2);
      stroke(colors.cut, 2);
    } else if (tool === 'Rotate') {
      // Project each rotation plane into an ellipse. Keep edge-on rings wide
      // enough to grab by limiting foreshortening in the guide only.
      for (const axis of ['x', 'y', 'z']) {
        const [u, v] = axes[axis],
          length = Math.hypot(u, v);
        const ratio = Math.max(0.31, Math.sqrt(Math.max(0, 1 - length * length)));
        const major = [-v / length, u / length],
          minor = [(u / length) * ratio, (v / length) * ratio];
        const point = (t) => [
          x + radius * (major[0] * Math.cos(t) + minor[0] * Math.sin(t)),
          y + radius * (major[1] * Math.cos(t) + minor[1] * Math.sin(t)),
        ];
        const path = Array.from({ length: 97 }, (_, i) => point((i * Math.PI) / 48));
        const direction = axis === 'x' ? (sn < 0 ? -1 : 1) : axis === 'y' && cs > 0 ? -1 : 1;
        const ring = { axis, major, minor, ratio, cx: x, cy: y, path, direction };
        rings.push(ring);
        ctx.beginPath();
        for (const [a, b] of path) ctx.lineTo(a, b);
        stroke(colors[axis], state.activeAxis === axis ? 4 : 2);
        if (state.activeAxis === axis && state.snap && state.ringPosition != null) {
          // Anchor zero to the grabbed point, not the ellipse's screen axes.
          const zero = state.ringPosition - direction * m['r' + axis];
          ctx.beginPath();
          for (let degrees = 0; degrees < 360; degrees += state.snap) {
            const [px, py] = point((zero + direction * degrees) * rad);
            const length = Math.hypot(px - x, py - y);
            const scale = (degrees % 90 === 0 ? 11 : 5) / length;
            ctx.moveTo(px, py);
            ctx.lineTo(px + (px - x) * scale, py + (py - y) * scale);
          }
          stroke('#fff', 1.6);
        }
        // Keep the grab points apart even while orbiting the bed.
        const target =
          axis === 'x'
            ? [x - radius, y + radius * 0.42]
            : axis === 'y'
              ? [x + radius * 0.65, y - radius * 0.86]
              : [x + radius * 0.72, y + radius * 0.5];
        let best = path[0],
          score = Infinity;
        for (const [a, b] of path) {
          const cost =
            Math.hypot(a - target[0], b - target[1]) +
            Object.values(anchors).reduce(
              (sum, p) => sum + Math.max(0, 52 - Math.hypot(a - p.x, b - p.y)) * 8,
              0,
            );
          if (cost < score) {
            score = cost;
            best = [a, b];
          }
        }
        if (state.activeAxis === axis && state.ringPosition != null) best = point(state.ringPosition * rad);
        handle(axis, ...best, ring);
      }
    } else {
      const moving = tool === 'Move';
      for (const axis of moving ? ['x', 'y'] : ['x', 'y', 'z']) {
        const [a, b] = axes[axis],
          length = Math.hypot(a, b);
        let dx = a / length,
          dy = b / length;
        // Put a nearly vertical scale axis on the opposite end from Z.
        const sign = !moving && axis !== 'z' && dy < -0.7 ? -1 : 1;
        dx *= sign;
        dy *= sign;
        const reach = axis === 'z' ? Math.max(radius, Math.min(top * k * 0.5 + 22, y - 26)) : radius;
        handle(axis, x + dx * reach, y + dy * reach, { dx, dy, length });
        const p = anchors[axis];
        line(p.x, p.y, colors[axis]);
        if (moving) {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(Math.atan2(dy, dx));
          ctx.beginPath();
          ctx.moveTo(22, 0);
          ctx.lineTo(7, -9);
          ctx.lineTo(7, 9);
          ctx.closePath();
          ctx.fillStyle = colors[axis];
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    return { anchors, rings };
  }

  function pick(canvas, event, axis) {
    const projection = view.get(canvas);
    if (!projection?.anchors) return null;
    if (axis) return projection.anchors[axis];
    const rect = canvas.getBoundingClientRect();
    let closest = null,
      distance = 14;
    for (const ring of projection.rings) {
      for (const [x, y] of ring.path) {
        const delta = Math.hypot(event.clientX - rect.left - x, event.clientY - rect.top - y);
        if (delta < distance) {
          distance = delta;
          closest = ring;
        }
      }
    }
    return closest;
  }

  function ringAngle(ring, x, y) {
    x -= ring.cx;
    y -= ring.cy;
    const { major, minor, ratio } = ring;
    return Math.atan2((x * minor[0] + y * minor[1]) / (ratio * ratio), x * major[0] + y * major[1]) / rad;
  }
  const speedColors = [
    [75, 131, 255],
    [59, 227, 204],
    [245, 230, 82],
    [252, 103, 43],
    [59, 227, 204],
  ];
  // The picked triangle's outward normal should point down after X/Y rotation.
  function layFace(canvas, m, x, y) {
    const hits = view.get(canvas)?.hits;
    if (!hits) return null;
    const rect = canvas.getBoundingClientRect();
    const i =
      Math.floor(((y - rect.top) * canvas.height) / rect.height) * canvas.width +
      Math.floor(((x - rect.left) * canvas.width) / rect.width);
    if (!hits[i]) return null;
    const { faces, vertices } = mesh(+canvas.dataset.id);
    const [a, b, c] = faces[hits[i] - 1].map((n) => vertices[n]);
    const edge = (p) => [(p[0] - a[0]) * m.sx, (p[1] - a[1]) * m.sy, (p[2] - a[2]) * m.sz];
    const [u, v, w] = edge(b),
      [r, s, t] = edge(c);
    const nx = v * t - w * s,
      ny = w * r - u * t,
      nz = u * s - v * r;
    return [round(Math.atan2(-ny, -nz) / rad), round(Math.atan2(nx, Math.hypot(ny, nz)) / rad)];
  }
  return { newCamera, fresh, geometry, sizes, draw, view, round, layFace, pick, ringAngle };
})();
