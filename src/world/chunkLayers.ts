import type Phaser from 'phaser';
import type { TiledMap, TrackMap } from '../game/TrackMap';
import type { TramNetwork } from '../game/TramNetwork';
import type { Terrain } from '../game/Terrain';
import { RoadMarkings } from '../game/RoadMarkings';
import { AddressPlates } from '../game/AddressPlates';
import { ShopSigns } from '../game/ShopSigns';

/** Terrain hillshade (height shadows) drawn over the map. Off for now; the height data still drives car physics. */
export const HILLSHADE_ENABLED = false;

/**
 * Everything the race draws per chunk on top of TrackMap's own layers. It lives here, not in RaceScene, because the bake
 * (scripts/world/inputs.ts) fingerprints the source files the ground picture comes from: the ones this module and TrackMap import.
 * `flat` decorators are in the baked picture and skipped on a baked chunk; the others stay live.
 */
export function addChunkLayers(scene: Phaser.Scene, track: TrackMap, map: TiledMap, tram: TramNetwork, terrain: Terrain | undefined) {
  if (terrain && HILLSHADE_ENABLED)
    track.addChunkDecorator('terrain', (key, x, y, w, h) => {
      const shade = terrain.drawChunk(scene, key, x, y, w, h, (px, py) => track.surfaceAt(px, py), (px, py) => track.groundAt(px, py));
      return shade && { objects: [shade], textures: [key] };
    }, { flat: true });
  const markings = new RoadMarkings(map);
  track.addChunkDecorator('markings', (key, x, y, w, h) => {
    const paint = markings.drawChunk(scene, key, x, y, w, h);
    return paint && { objects: [paint], textures: [key] };
  }, { flat: true });
  track.addChunkDecorator('barriers', (key, x, y, w, h) => {
    const lines = track.barriers.drawChunk(scene, key, x, y, w, h);
    return lines && { objects: [lines], textures: [key] };
  }, { flat: true });
  track.addChunkDecorator('furniture', (key, x, y, w, h) => {
    const things = track.furniture.drawChunk(scene, key, x, y, w, h);
    return things && { objects: [things], textures: [key] };
  }, { flat: true });
  track.addChunkDecorator('furnitureTops', (key, x, y, w, h) => {
    const tops = track.furniture.drawTops(scene, key, x, y, w, h);
    return tops && { objects: [tops], textures: [key] };
  }, { flat: false });
  track.addChunkDecorator('parkedCars', (_key, x, y, w, h) => {
    const cars = track.parkedCars.drawChunk(scene, x, y, w, h);
    return cars && { objects: cars };
  }, { flat: false });
  track.addChunkDecorator('entrances', (key, x, y, w, h) => {
    const doors = track.entrances.drawChunk(scene, key, x, y, w, h);
    return doors && { objects: [doors], textures: [key] };
  }, { flat: true });
  const plates = new AddressPlates(map);
  track.addChunkDecorator('plates', (key, x, y, w, h) => {
    const sign = plates.drawChunk(scene, key, x, y, w, h);
    return sign && { objects: [sign], textures: [key] };
  }, { flat: true });
  const shopSigns = new ShopSigns(map);
  track.addChunkDecorator('shopSigns', (key, x, y, w, h) => {
    const sign = shopSigns.drawChunk(scene, key, x, y, w, h);
    return sign && { objects: [sign], textures: [key] };
  }, { flat: true });
  track.addChunkDecorator('tramRails', (key, x, y, w, h) => {
    const rails = tram.drawChunk(scene, key, x, y, w, h);
    return rails && { objects: [rails], textures: [key] };
  }, { flat: true });
}
