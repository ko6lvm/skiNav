/**
 * Canonical resort registry matching pack-builder/resorts/<id>/overrides.json.
 */

export function canonSlug(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function normKey(name) {
  return String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

export const RESORTS = {
  "bear-valley": {
    resortId: "bear-valley",
    name: "Bear Valley Mountain Resort",
    icecoastSlug: "bear-valley-mountain-resort",
    timezone: "America/Los_Angeles",
    liftAliases: {
      [normKey("MOKELUMNE EXPRESS")]: "mokelumne-express",
      [normKey("POLAR EXPRESS")]: "polar-express",
      [normKey("KOALA")]: "koala",
      [normKey("GRIZZLY")]: "grizzly",
      [normKey("POOH CHAIR")]: "pooh-bear",
      [normKey("POOH BEAR")]: "pooh-bear",
      [normKey("CUB")]: "cub",
      [normKey("SUPER CUB")]: "super-cub",
      [normKey("PANDA")]: "panda",
      [normKey("LIFT - LITTLE CUB CARPET")]: "lil-cub",
      [normKey("LIL' CUB")]: "lil-cub",
      [normKey("LITTLE CUB")]: "lil-cub",
    },
    trailAliases: {
      [normKey("Bruc's Run")]: "bruces-run",
      [normKey("Bruce's Run")]: "bruces-run",
      [normKey("Murry's Meadow")]: "maurys-meadow",
      [normKey("Maury's Meadow")]: "maurys-meadow",
      [normKey("Red Barron")]: "red-baron",
      [normKey("Red Baron")]: "red-baron",
      [normKey("Porrige Bowl")]: "porridge-bowl",
      [normKey("Porridge Bowl")]: "porridge-bowl",
      [normKey("Kohoutek Gully")]: "kohoutek-gulley",
      [normKey("Kohoutek Gulley")]: "kohoutek-gulley",
      [normKey("Sea of Hunt")]: "sea-hunt",
      [normKey("Sea Hunt")]: "sea-hunt",
      [normKey("Spring Gap Road")]: "spring-gap",
      [normKey("Spring Gap")]: "spring-gap",
    },
  },
};
