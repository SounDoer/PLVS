// Standalone visual fixture. All bands share the same synthetic scene clock.
(() => {
  const get = (id) => document.getElementById(id);
  const canvas = document.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const radians = (deg) => (deg * Math.PI) / 180;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const styles = getComputedStyle(document.documentElement);
  const color = (token) => styles.getPropertyValue(token).trim();
  const floorColor = color("--ui-spectrum-primary");
  const upperColor = color("--ui-spectrum-secondary");
  const grid = color("--border");
  const ink = color("--foreground");
  const speakers = [
    ["C", 0],
    ["R", 30],
    ["Rs", 100],
    ["Rrs", 145],
    ["Lrs", -145],
    ["Ls", -100],
    ["L", -30],
    ["Tfl", -45, 45],
    ["Tfr", 45, 45],
    ["Trr", 135, 45],
    ["Trl", -135, 45],
  ].map(([name, az, el = 0]) => {
    const h = Math.cos(radians(el));
    return {
      name,
      upper: el > 0,
      pos: [h * Math.sin(radians(az)), Math.sin(radians(el)), h * Math.cos(radians(az))],
    };
  });
  let yaw = 0.28;
  let tilt = 0.52;
  let time = 6;
  let playing = false;
  let previous;
  function bands(name) {
    const fade = clamp((11.5 - time) / 2.5, 0, 1);
    const rain = clamp((time - 2) / 2, 0, 1);
    const speech = clamp((9 - time) / 1.5, 0, 1) * (0.8 + 0.2 * Math.cos(time * 8));
    const front = name === "R" ? clamp((time - 4) / 1.5, 0, 1) * 0.68 : 0;
    const upper = name === "Tfr" ? rain * 0.84 : 0;
    return Array.from({ length: 20 }, (_, i) => {
      const mid = Math.exp(-0.5 * ((i - 10) / 2.7) ** 2);
      const high = Math.exp(-0.5 * ((i - 16) / 2.1) ** 2);
      return fade * ((name === "C" ? speech : 0) * mid + (front + upper) * high);
    });
  }
  function draw() {
    const { width, height } = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const scale = Math.min(width * 0.4, height * 0.54);
    const origin = [width / 2, height * 0.61];
    function project([x, y, z], r = 1) {
      const side = x * Math.cos(yaw) - z * Math.sin(yaw);
      const depth = x * Math.sin(yaw) + z * Math.cos(yaw);
      return [
        origin[0] + scale * r * side,
        origin[1] - scale * r * (y * Math.cos(tilt) + depth * Math.sin(tilt)),
      ];
    }
    function line(points, stroke, weight = 1) {
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.strokeStyle = stroke;
      ctx.lineWidth = weight;
      ctx.stroke();
    }
    for (const elevation of [0, Math.PI / 4]) {
      const ring = Array.from({ length: 97 }, (_, i) => {
        const a = (i * Math.PI) / 48;
        return project([
          Math.cos(elevation) * Math.sin(a),
          Math.sin(elevation),
          Math.cos(elevation) * Math.cos(a),
        ]);
      });
      line(ring, grid);
    }
    const balance = get("mode").value === "Balance";
    const centre = [0, 0, 0];
    let total = 0;
    const contours = [[], []];
    for (const { name, pos, upper } of speakers) {
      const values = bands(name);
      const energy = values.reduce((sum, v) => sum + v * v, 0);
      const radius = clamp(Math.sqrt(energy / 4.8), 0, 1);
      const tone = upper ? upperColor : floorColor;
      line([origin, project(pos)], grid);
      if (balance) {
        const end = project(pos, radius);
        contours[Number(upper)].push(end);
        if (energy > 0.001) line([origin, end], tone, 3);
      } else {
        values.forEach((v, i) => {
          if (v < 0.008) return;
          ctx.globalAlpha = v;
          line([project(pos, (i + 0.45) / 21), project(pos, (i + 1.3) / 21)], tone, 5);
        });
        ctx.globalAlpha = 1;
      }
      pos.forEach((v, k) => (centre[k] += v * energy));
      total += energy;
    }
    if (balance) {
      contours.forEach((points, i) => line([...points, points[0]], i ? upperColor : floorColor));
      if (total > 0.003) {
        const [x, y] = project(centre.map((v) => v / total));
        line(
          [
            [x - 4, y],
            [x + 4, y],
          ],
          ink,
          2
        );
        line(
          [
            [x, y - 4],
            [x, y + 4],
          ],
          ink,
          2
        );
      }
    }
    ctx.font = "600 12px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const { name, pos, upper } of speakers) {
      const [x, y] = project(pos, 1.09);
      ctx.fillStyle = color("--background");
      ctx.fillRect(x - 12, y - 8, 24, 16);
      ctx.fillStyle = upper ? upperColor : ink;
      ctx.fillText(name, x, y);
    }
    get("legend").textContent = balance
      ? "Fixed Level · + Energy Centre"
      : "Inner → Outer · Low → High Frequency";
    get("clock").textContent = time.toFixed(1) + " s";
    get("scene").textContent =
      time < 2
        ? "Centre dialogue"
        : time < 4
          ? "Rain overhead right"
          : time < 9
            ? "Rain at R and Tfr"
            : time < 11.5
              ? "Rain fading"
              : "Silence";
  }
  function tick(now) {
    if (!playing) return;
    if (previous !== undefined) time = (time + (now - previous) / 1000) % 12;
    previous = now;
    get("time").value = time;
    draw();
    frame = requestAnimationFrame(tick);
  }
  let frame;
  get("play").onclick = () => {
    playing = !playing;
    get("play").textContent = playing ? "Pause" : "Play";
    previous = undefined;
    if (playing) frame = requestAnimationFrame(tick);
    else cancelAnimationFrame(frame);
  };
  get("time").oninput = () => {
    time = Number(get("time").value);
    draw();
  };
  get("mode").onchange = draw;
  get("reset").onclick = () => {
    yaw = 0.28;
    tilt = 0.52;
    draw();
  };
  get("size").onclick = () => {
    get("size").setAttribute(
      "aria-pressed",
      document.querySelector("main").classList.toggle("compact")
    );
    draw();
  };
  let drag;
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    drag = [e.clientX, e.clientY, yaw, tilt];
  };
  canvas.onpointermove = (e) => {
    if (!drag) return;
    yaw = drag[2] + (e.clientX - drag[0]) * 0.009;
    tilt = clamp(drag[3] + (e.clientY - drag[1]) * 0.009, 0.12, 1.45);
    draw();
  };
  canvas.onlostpointercapture = () => {
    drag = undefined;
  };
  canvas.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    yaw += (Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft")) * 0.12;
    tilt = clamp(
      tilt + (Number(e.key === "ArrowUp") - Number(e.key === "ArrowDown")) * 0.12,
      0.12,
      1.45
    );
    draw();
  };
  new ResizeObserver(draw).observe(canvas);
  draw();
})();
