// Runs inside the game page (freeze.ts evaluates this file as text). Freezes the game and hands back one 512 px chunk at a time:
// the picture of everything flat (the chunk's ground tiles and its objects below depth 5, plus the Kaktus bed) and the surface of every pixel.
(() => {
  const SIZE = 512; // one chunk
  const FLAT_BELOW = 5; // skid marks (5), people, vehicles, poles and trees stay live
  const game = window.game;
  const race = game.scene.getScene('Race');
  const track = race.track;
  const cam = race.cameras.main;
  let time = performance.now();
  let code = {};

  const base64 = (blob) =>
    new Promise((ok, bad) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(',')[1]);
      r.onerror = () => bad(r.error);
      r.readAsDataURL(blob);
    });

  window.__freeze = {
    setup(names) {
      for (const s of game.scene.getScenes(true)) if (s !== race) s.scene.stop();
      race.scene.pause();
      game.loop.sleep();
      game.scale.resize(SIZE, SIZE);
      cam.stopFollow();
      cam.setSize(SIZE, SIZE);
      cam.removeBounds();
      cam.setRoundPixels(true);
      code = Object.fromEntries(names.map((n, i) => [n, i]));
      return { width: track.widthPx, height: track.heightPx, baked: !!track.baked };
    },
    async frame(cx, cy) {
      const x0 = cx * SIZE;
      const y0 = cy * SIZE;
      cam.setScroll(x0, y0);
      cam.preRender();
      track.updateChunks(cam.worldView);
      const flat = new Set();
      for (const chunk of track.chunks.values()) {
        for (const o of chunk.objects) if ((o.depth ?? 0) < FLAT_BELOW) flat.add(o);
        for (const l of chunk.map?.layers ?? []) if (l.name === 'ground') flat.add(l.tilemapLayer);
      }
      for (const o of race.children.list) o.visible = flat.has(o) || o.texture?.key === 'kaktusbed';
      time += 16;
      game.step(time, 16);
      const png = await new Promise((ok) => game.canvas.toBlob(ok, 'image/png'));
      const surface = new Uint8Array(SIZE * SIZE);
      for (let y = 0; y < SIZE; y++)
        for (let x = 0; x < SIZE; x++) {
          const wx = x0 + x;
          const wy = y0 + y;
          if (wx >= track.widthPx || wy >= track.heightPx) continue;
          const s = track.surfaceAt(wx + 0.5, wy + 0.5);
          if (!(s in code)) throw new Error(`surface ${s} at ${wx},${wy} has no code`);
          surface[y * SIZE + x] = code[s];
        }
      const packed = new Blob([surface]).stream().pipeThrough(new CompressionStream('gzip'));
      return { png: await base64(png), surface: await base64(await new Response(packed).blob()) };
    },
  };
})();
