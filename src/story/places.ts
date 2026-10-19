/**
 * Story places: where things happen. Positions are lat/lon (like `START_PLACES` and `SHOPS`), so they survive the map
 * being regenerated; the game turns them into map pixels with `latLonToPx`. `name` is what the player sees: in-game names
 * are fictional, the OSM spot they stand in for is noted in a comment.
 */
export interface Place {
  id: string;
  /** Shown on the HUD (uppercase, 3x5 font). */
  name: string;
  lat: number;
  lon: number;
  /** How close the player has to get to count as arrived, in px. */
  radius: number;
}

const p = (id: string, name: string, lat: number, lon: number, radius = 28): Place => ({ id, name, lat, lon, radius });

export const PLACES: readonly Place[] = [
  // Verified street spots, shared with the title-screen start places.
  p('radhuset', 'RÅDHUSET', 58.592197, 16.18615), // Nya Rådstugugatan by the city hall
  p('resecentrum', 'RESECENTRUM', 58.595945, 16.182701), // Norra Promenaden by the station
  p('gamla-torget', 'GAMLA TORGET', 58.588379, 16.185907),
  p('industrilandskapet', 'INDUSTRILANDSKAPET', 58.587857, 16.181171), // Kvarngatan at Holmentorget
  p('kristinaplatsen', 'KRISTINAPLATSEN', 58.584103, 16.190271),
  // Chapter 1: the opening in Karl Johans park. The bed is OSM way 93314170 (drawn by Landmarks); the van stands on the gravel path to its east.
  // Micke lies on the north half of the bed (feet at this spot, body to the right); the paper lies on the lawn just north-east of it.
  p('kaktusplanteringen', 'KAKTUSPLANTERINGEN', 58.594189, 16.18454),
  p('kaktus-tidning', 'TIDNINGEN', 58.594238, 16.184568),
  // Where the camera starts: on the lawn north-east of the bed, with the dog walker coming in from the east.
  p('kaktus-kamera', 'PARKEN', 58.594273, 16.184745),
  p('kaktus-agare-start', 'PARKEN', 58.594296, 16.184803),
  p('kaktus-hund-start', 'PARKEN', 58.594283, 16.184765),
  // The owner stands NE of the bed with the dog a few metres off, nearer Micke. They leave across the park to the north-east.
  p('kaktus-agare', 'PARKEN', 58.594251, 16.184641),
  p('kaktus-hund', 'PARKEN', 58.594229, 16.184592),
  p('kaktus-bort', 'PARKEN', 58.594349, 16.184843),
  p('kaktus-bort-hund', 'PARKEN', 58.594356, 16.18486),
  p('kaktus-van', 'BUDBILEN', 58.594205, 16.184742), // on the gravel path east of the bed
  // Later places are added here as their chapters are built (Kaktusplanteringen, Herrebrogatan, ...).
];

export function placeById(id: string): Place | undefined {
  return PLACES.find((q) => q.id === id);
}
