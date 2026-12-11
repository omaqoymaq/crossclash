# Puzzle format

`puzzles/<size>.json` = `{ size, count, puzzles: [Puzzle] }`.

```jsonc
{
  "id": "R1a2b3c4d",          // size letter + hash of the solution grid (uniqueness key)
  "size": "regular",          // regular 9×9 · large 11×12 · xl 13×15 (max word length 7 / 6 / 6, plus long anchors)
  "w": 9, "h": 9,
  "rows": ["#H#G#B#G#", "CAMERA#OD", ...],   // '#' = clue square, letters = solution
  "clues": [{
    "id": 0, "at": [0,0],      // clue square
    "arrow": "downRight",      // right | down | downRight | rightDown
    "dir": "across", "start": [1,0], "len": 6,
    "answer": "CAMERA", "text": "Photographic equipment",
    "options": ["Photographic equipment", "Snapper", "Lens"],  // every hand-written clue; one is picked per game
    "anchor": true             // only on the long anchor words
  }],
  "revealed": [[3,4], ...],   // starter letters shown at the beginning
  "stats": { "words": 31, "tiles": 48, "bag": {"A": 6, ...}, "seed": 1000 }
}
```

Players never receive `answer` or the solution letters during a game (see `viewFor` in `public/js/engine.js`).

## Long anchor words

Each puzzle is built around long words (8 to 10 letters) placed before the rest of the grid:
Regular 2, Large 4, ExtraLarge 5. Anchors never run parallel on neighbouring lines, and at most one
pair of anchors crosses in a Large or ExtraLarge grid, because crossings between long words choke the
fill. ExtraLarge was asked for 12; tests on a 13×15 arrowword showed 5 fills reliably (about 10 s per
puzzle), 6 fills only about half the time even with three crossings allowed, and 8 or more never
fills. More hand-clued long words would raise that ceiling a little, not to 12.

## Clue rotation

`options` holds every hand-written clue for the answer (3 to 5). At the start of a game
`pickClues` in `public/js/engine.js` chooses one per clue, preferring options this player has not met:
the browser keeps hashes of clue texts it has shown (`cc.seenClues`, last 2,000). In rooms both
players send their hashes and the server avoids clues either has seen.

## Special puzzles

`public/puzzles/special-<theme>.json` holds one Large puzzle built only from `generator/data/themes/<theme>.txt`
(`ANSWER|Clue|Clue|Clue`). The home screen's **Special themes** button lists them from `public/js/specials.js`;
the worker imports the same files so friend rooms can use them. Themes: Christmas, Bake Off & baking,
Ted Lasso, Dog breeds, Italy vacation, Canada (criss-cross) and Thanksgiving (older dense grid).

    node generator/cli.mjs --theme dogs --size large --title "Dog breeds special" --tries 400 --seed 3

Specials use a **criss-cross** layout (`generator/crisscross.mjs`): theme words are placed one at a time,
each crossing words already on the board, so every answer is on theme. Squares no word uses become blank
(a clue square with no clue). Answers can be names or phrases: `ROY KENT|...` goes in the grid as ROYKENT and
its clues get the word lengths, "(3,4)". A word that sits inside another one on the board (ROJAS in
DANIROJAS) is skipped. `--dense` gives the older dense grid, which fills gaps from the everyday word list.
