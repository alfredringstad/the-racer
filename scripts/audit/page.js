// Runs inside the game page (render.ts evaluates this file as text; nothing imports it, so it also works on older versions of the game).
// Freezes the game, hides everything that moves, and hands back one square of the map at a time: the picture, and per pixel what the game says is there.
(() => {
  const SIZE = 1024; // two chunks
  const SURFACES = ['', 'building', 'water', 'asphalt', 'cobble', 'paving', 'grass', 'gravel', 'tree'];
  const CODE = Object.fromEntries(SURFACES.map((s, i) => [s, i]));
  const game = window.game;
  const race = game.scene.getScene('Race');
  const track = race.track;
  const cam = race.cameras.main;
  let time = performance.now();

  const base64 = (blob) =>
    new Promise((ok, bad) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(',')[1]);
      r.onerror = () => bad(r.error);
      r.readAsDataURL(blob);
    });

  window.__audit = {
    /** How long chunk builds took during this render (games from before ChunkStats: undefined). */
    stats() {
      return track.buildStats && { chunks: track.buildStats.chunks, maxChunkMs: track.buildStats.maxChunkMs, stages: track.buildStats.summary() };
    },
    setup() {
      for (const s of game.scene.getScenes(true)) if (s !== race) s.scene.stop();
      race.scene.pause();
      track.buildStats?.reset();
      game.loop.sleep();
      game.scale.resize(SIZE, SIZE);
      cam.stopFollow();
      cam.setSize(SIZE, SIZE);
      cam.removeBounds();
      cam.setRoundPixels(true);
      return { width: track.widthPx, height: track.heightPx, size: SIZE, surfaces: SURFACES, fields: [...track.chunks.values()].some((c) => 'field' in c) };
    },
    async frame(x0, y0) {
      cam.setScroll(x0, y0);
      cam.preRender();
      track.updateChunks(cam.worldView);
      await track.whenLoaded?.(); // baked chunk pictures load asynchronously
      // Only what belongs to the map: the chunks' own objects and the one-off landmarks. No cars, people, HUD or night lighting.
      const map = new Set();
      for (const chunk of track.chunks.values()) {
        for (const o of chunk.objects) map.add(o);
        for (const l of chunk.map?.layers ?? []) map.add(l.tilemapLayer); // no tilemap on a baked chunk
      }
      for (const o of race.children.list) o.visible = map.has(o) || o.texture?.key === 'kaktusbed';
      time += 16;
      game.step(time, 16);
      const png = await new Promise((ok) => game.canvas.toBlob(ok, 'image/png'));

      const surface = new Uint8Array(SIZE * SIZE);
      const level = new Uint8Array(SIZE * SIZE); // the raw SurfaceField byte of drawn pixels (cover level, deck, over water)
      for (let y = 0; y < SIZE; y++)
        for (let x = 0; x < SIZE; x++) {
          const wx = x0 + x;
          const wy = y0 + y;
          if (wx < track.widthPx && wy < track.heightPx) surface[y * SIZE + x] = CODE[track.surfaceAt(wx + 0.5, wy + 0.5)] ?? 0;
        }
      for (const { field: f } of track.chunks.values()) {
        if (!f || f.x0 < x0 || f.y0 < y0 || f.x0 >= x0 + SIZE || f.y0 >= y0 + SIZE) continue;
        const margin = (f.pw - f.w) / 2;
        for (let y = 0; y < f.h; y++)
          for (let x = 0; x < f.w; x++) {
            const v = f.data[(y + margin) * f.pw + x + margin];
            if (v & 16) level[(f.y0 - y0 + y) * SIZE + f.x0 - x0 + x] = v; // 16 = DRAWN
          }
      }
      const packed = new Blob([surface, level]).stream().pipeThrough(new CompressionStream('gzip'));
      return { png: await base64(png), pixels: await base64(await new Response(packed).blob()) };
    },
  };
})();
