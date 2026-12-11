// Themed one-off puzzles ("specials"). All are Large grids built by
// `node generator/cli.mjs --theme <id> --size large` into public/puzzles/special-<id>.json.
// The worker (worker/index.js) imports the same list for friend rooms.
export const SPECIALS = [
  { id: 'christmas', emoji: '🎄', name: 'Christmas', blurb: 'Santa, carols, crackers and the nativity' },
  { id: 'baking', emoji: '🧁', name: 'Bake Off', blurb: 'The tent, the judges and baking in general' },
  { id: 'tedlasso', emoji: '⚽', name: 'Ted Lasso', blurb: 'AFC Richmond, biscuits and believing' },
  { id: 'dogs', emoji: '🐕', name: 'Dog breeds', blurb: 'From Chihuahuas to wolfhounds' },
  { id: 'italy', emoji: '🇮🇹', name: 'Italy vacation', blurb: 'Dolomites, Lake Como, Tuscan wineries, Rome' },
  { id: 'canada', emoji: '🍁', name: 'Canada', blurb: 'Maple syrup, Mounties, hockey and lakes' },
  { id: 'thanksgiving', emoji: '🦃', name: 'Thanksgiving', blurb: 'Turkey, pilgrims, pie and parades' },
];
export const specialById = (id) => SPECIALS.find((s) => s.id === id);
