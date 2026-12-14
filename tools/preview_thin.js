/* PREVIEW ONLY: restyles the running app in the browser to try a brighter "bluebird day" direction.
   Run through tools/shot.js as the script argument. Nothing here is part of the published app. */
(async function () {
  const m = window.__map, S = window.__ski, R = window.SkiRoute;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ---- light and colour: bright snow with blue shadows, deep pine forest, blue sky */
  document.getElementById('map').style.background = 'linear-gradient(#3f8fe6 0%, #8cc4f5 32%, #dff0fd 62%, #ffffff 100%)';
  m.setPaintProperty('bg', 'background-color', '#ffffff');
  m.setPaintProperty('shade', 'hillshade-shadow-color', '#2f62b0');
  m.setPaintProperty('shade', 'hillshade-highlight-color', '#ffffff');
  m.setPaintProperty('shade', 'hillshade-accent-color', '#6d9fe0');
  m.setPaintProperty('shade', 'hillshade-exaggeration', 0.8);
  m.setPaintProperty('forest', 'fill-color', '#3f8562');
  m.setPaintProperty('forest', 'fill-opacity', 0.9);
  m.setLayoutProperty('forest-trees', 'visibility', 'none');
  m.setPaintProperty('water', 'fill-color', '#5aa9ee');
  m.setPaintProperty('streams', 'line-color', '#5aa9ee');
  m.setPaintProperty('roads-case', 'line-color', '#b9c4d2');
  m.setPaintProperty('areas', 'fill-opacity', 0.1);

  /* ---- buildings: warm timber walls with snow on the roof */
  m.setPaintProperty('buildings', 'fill-extrusion-color', ['interpolate', ['linear'], ['get', 'h'], 6, '#c98d5c', 11, '#b97a52', 15, '#8f6a58']);
  m.setPaintProperty('buildings', 'fill-extrusion-opacity', 1);
  if (!m.getLayer('roofs')) {
    m.addLayer({ id: 'roofs', type: 'fill-extrusion', source: 'buildings', minzoom: 12,
      paint: { 'fill-extrusion-color': '#ffffff', 'fill-extrusion-base': ['get', 'h'], 'fill-extrusion-height': ['+', ['get', 'h'], 1.4], 'fill-extrusion-vertical-gradient': false } }, 'pois-dot');
  }

  /* ---- runs and lifts: bolder, cleaner */
  const k = ['case', ['==', ['get', 'ok'], 1], 1, 0.6];
  const W = (a, b, c, d) => ['interpolate', ['linear'], ['zoom'], 11, ['*', k, a], 13, ['*', k, b], 15, ['*', k, c], 17, ['*', k, d]];
  m.setPaintProperty('runs-line', 'line-width', W(1.2, 2.2, 3.6, 6));
  m.setPaintProperty('runs-dash', 'line-width', W(1.2, 2.2, 3.6, 6));
  const kc = ['case', ['all', ['==', ['get', 'ok'], 1], ['==', ['get', 'closed'], 0]], 1, 0];
  m.setPaintProperty('runs-casing', 'line-width', ['interpolate', ['linear'], ['zoom'], 11, ['*', kc, 2.4], 13, ['*', kc, 3.8], 15, ['*', kc, 5.8], 17, ['*', kc, 9]]);
  m.setPaintProperty('lifts-line', 'line-width', ['interpolate', ['linear'], ['zoom'], 11, 0.9, 14, 1.6, 17, 2.6]);
  m.setPaintProperty('lifts-casing', 'line-width', ['interpolate', ['linear'], ['zoom'], 11, 1.8, 14, 3.2, 17, 5]);
  m.setPaintProperty('roads', 'line-width', ['interpolate', ['linear'], ['zoom'], 12, 0.4, 17, ['case', ['==', ['get', 'major'], 1], 5, 2.6]]);
  m.setPaintProperty('roads-case', 'line-width', ['interpolate', ['linear'], ['zoom'], 12, 0.8, 17, ['case', ['==', ['get', 'major'], 1], 6.6, 3.8]]);
  m.setPaintProperty('runs-snow', 'line-width', ['interpolate', ['exponential', 2], ['zoom'], 10, 0.6, 20, 620]);
  const key = document.createElement('div');
  key.innerHTML = '<span><i style="background:#17a352"></i>Green: easy</span><span><i style="background:#e02b30"></i>Red: medium</span><span><i style="background:#15130f"></i>Black: hard</span><span><i style="background:#1d2433;height:3px;border-radius:2px"></i>Lift</span>';
  key.style.cssText = 'position:fixed;z-index:550;left:10px;right:10px;bottom:calc(env(safe-area-inset-bottom,0px) + 92px);display:flex;gap:6px;flex-wrap:nowrap;justify-content:flex-start;pointer-events:none';
  Array.from(key.children).forEach((el) => { el.style.cssText = 'display:inline-flex;align-items:center;gap:6px;background:#fff;border-radius:999px;padding:6px 10px;font:600 12.5px -apple-system,system-ui,sans-serif;color:#14213d;box-shadow:0 3px 12px rgba(20,45,90,.2);white-space:nowrap';
    const dot = el.querySelector('i'); dot.style.display = 'inline-block'; dot.style.width = '14px'; if (!dot.style.height) { dot.style.height = '5px'; dot.style.borderRadius = '3px'; } });
  document.body.appendChild(key);
  document.querySelector('.maplibregl-ctrl-bottom-left').style.display = 'none';
  document.getElementById('side').style.bottom = 'calc(env(safe-area-inset-bottom,0px) + 140px)';
  m.setPaintProperty('lifts-line', 'line-color', '#1d2433');
  m.setPaintProperty('lifts-label', 'text-color', '#1d2433');

  /* ---- little pine trees standing on the mountain, placed inside the real forest outlines */
  const sc = await (await fetch('scene.json')).json();
  const c = document.createElement('canvas'); c.width = 44; c.height = 60;
  const x = c.getContext('2d');
  x.fillStyle = 'rgba(20,40,70,0.25)'; x.beginPath(); x.ellipse(24, 56, 13, 3.5, 0, 0, 7); x.fill();
  x.fillStyle = '#5b3d26'; x.fillRect(20, 46, 4, 10);
  [[22, 4, 13, 24, '#2f7a55'], [22, 16, 16, 38, '#276a49'], [22, 28, 19, 50, '#1f5a3d']].forEach(([cx, top, half, bottom, col]) => {
    x.fillStyle = col; x.beginPath(); x.moveTo(cx, top); x.lineTo(cx + half, bottom); x.lineTo(cx - half, bottom); x.closePath(); x.fill();
    x.fillStyle = 'rgba(255,255,255,0.92)'; x.beginPath(); x.moveTo(cx, top); x.lineTo(cx + half * 0.55, top + (bottom - top) * 0.5); x.lineTo(cx - half * 0.1, top + (bottom - top) * 0.38); x.lineTo(cx - half * 0.5, top + (bottom - top) * 0.55); x.closePath(); x.fill();
  });
  m.addImage('pine', x.getImageData(0, 0, 44, 60), { pixelRatio: 2 });

  const inRing = (lon, lat, ring) => {
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  const polys = sc.forest.map((rings) => {
    let w = 180, s = 90, e = -180, n = -90;
    rings[0].forEach((p) => { if (p[0] < w) w = p[0]; if (p[0] > e) e = p[0]; if (p[1] < s) s = p[1]; if (p[1] > n) n = p[1]; });
    return { rings, box: [w, s, e, n] };
  });
  const inForest = (lon, lat) => polys.some((p) => lon >= p.box[0] && lon <= p.box[2] && lat >= p.box[1] && lat <= p.box[3] &&
    inRing(lon, lat, p.rings[0]) && !p.rings.slice(1).some((h) => inRing(lon, lat, h)));
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const trees = [], stepLat = 0.00074, stepLon = 0.00102;       // roughly one tree every 83 m
  for (let lat = 42.838; lat < 42.896; lat += stepLat) {
    for (let lon = 140.630; lon < 140.722; lon += stepLon) {
      const la = lat + (rnd() - 0.5) * stepLat * 0.9, lo = lon + (rnd() - 0.5) * stepLon * 0.9;
      if (!inForest(lo, la)) continue;
      const loc = R.locate(S.net, la, lo);
      if (loc.run || loc.runDist < 30 || loc.liftDist < 14) continue;   // keep pistes and lift lines clear
      trees.push({ type: 'Feature', properties: { s: 0.75 + rnd() * 0.5 }, geometry: { type: 'Point', coordinates: [lo, la] } });
    }
  }
  m.addSource('trees', { type: 'geojson', data: { type: 'FeatureCollection', features: trees } });
  m.addLayer({ id: 'trees', type: 'symbol', source: 'trees', minzoom: 11.5,
    layout: { 'icon-image': 'pine', 'icon-anchor': 'bottom', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-pitch-alignment': 'viewport',
      'icon-size': ['interpolate', ['exponential', 1.7], ['zoom'], 12, ['*', 0.26, ['get', 's']], 14, ['*', 0.6, ['get', 's']], 16, ['*', 1.3, ['get', 's']], 18, ['*', 2.6, ['get', 's']]] } }, 'buildings');

  /* ---- interface: white cards, soft shadows, one blue accent, no black outlines */
  const css = document.createElement('style');
  css.textContent = `
    :root { --paper: #ffffff; --card: #ffffff; --ink: #14213d; --soft: #5b6b85; --line: #e3e8f0; }
    body { font-family: -apple-system, "SF Pro Rounded", "Helvetica Neue", system-ui, sans-serif; }
    .pill, .round, #sheet, .chip-btn, .head .x, .row, ol.steps li, .card { border: 0 !important; box-shadow: 0 6px 22px rgba(20, 45, 90, .18) !important; }
    .pill { border-radius: 20px; }
    .pill:not(.d0):not(.d1):not(.d2):not(.d3):not(.lift) { background: #fff; }
    .pill.d0 { background: linear-gradient(135deg, #18a558, #0f8a47); }
    .round { background: #fff; color: #14213d; }
    .round.on { background: #1667e0; color: #fff; }
    #sheet { border-radius: 26px 26px 0 0; padding-top: 16px; }
    .big { border: 0; background: linear-gradient(135deg, #2b7bf3, #1457d6); color: #fff; border-radius: 18px; box-shadow: 0 8px 20px rgba(22, 103, 224, .35); }
    .big.ghost { background: #eef3fb; color: #14213d; box-shadow: none; }
    .chip-btn { background: #eef3fb; box-shadow: none !important; border-radius: 18px; }
    .row, ol.steps li { box-shadow: 0 2px 10px rgba(20, 45, 90, .08) !important; border-radius: 16px; }
    .verdict.good { border: 0; background: #e5f6ec; border-radius: 14px; }
    ol.steps .n { background: #1667e0; }
    .maplibregl-ctrl-attrib { opacity: .75; }
  `;
  document.head.appendChild(css);
  await wait(2500);
  console.warn('preview trees: ' + trees.length);
})();
